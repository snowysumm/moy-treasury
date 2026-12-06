"""Fetch and normalize free exchange snapshots. Each feed stays independently recoverable."""
import argparse
import csv
from calendar import monthrange
from io import StringIO
from urllib.request import urlopen
from datetime import date, datetime
from math import isfinite
from pathlib import Path
import re

from scripts.market_history import get
from scripts.market_storage import encode, read, replace
from scripts.update_quotes import TAIPEI

W = "https://openapi.twse.com.tw/v1/"
P = "https://www.tpex.org.tw/openapi/v1/"
FEEDS = {
    "TWSE": {"revenue": W+"opendata/t187ap05_L", "income": W+"opendata/t187ap06_L_ci",
             "balance": W+"opendata/t187ap07_L_ci", "valuation": W+"exchangeReport/BWIBBU_ALL",
             "profile": W+"opendata/t187ap03_L", "trading": W+"exchangeReport/STOCK_DAY_ALL"},
    "TPEx": {"revenue": P+"mopsfin_t187ap05_O", "income": P+"mopsfin_t187ap06_O_ci",
             "balance": P+"mopsfin_t187ap07_O_ci", "valuation": P+"tpex_mainboard_peratio_analysis",
             "profile": "https://mopsfin.twse.com.tw/opendata/t187ap03_O.csv", "trading": P+"tpex_mainboard_daily_close_quotes"}
}
ROOT = Path("data/screener")
FIELDS = {
    "revenue": {"revenue": ("營業收入-當月營收",), "growth": ("營業收入-去年同月增減(%)",)},
    "income": {"eps": ("基本每股盈餘（元）", "基本每股盈餘(元)"),
               "sales": ("營業收入",), "gross": ("營業毛利（毛損）淨額", "營業毛利（毛損）"),
               "net": ("淨利（淨損）歸屬於母公司業主",)},
    "balance": {"assets": ("資產總計",), "liabilities": ("負債總計",), "equity": ("歸屬於母公司業主之權益合計", "歸屬於母公司業主之權益總計")},
    "valuation": {"pe": ("PEratio", "PriceEarningRatio"), "pb": ("PBratio", "PriceBookRatio"),
                  "yield": ("DividendYield", "YieldRatio")},
    "profile": {"shares": ("已發行普通股數或TDR原股發行股數", "普通股發行股數", "已發行普通股數")},
    "trading": {"turnover": ("TradeValue", "TransactionAmount"), "close": ("ClosingPrice", "Close")},
}
CODE_KEYS = ("公司代號", "SecuritiesCompanyCode", "Code")


def pick(row, keys):
    return next((row.get(k) for k in keys if row.get(k) not in (None, "")), None)


def numerical(value):
    if value is None:
        return None
    try:
        result = float(str(value).strip().replace(",", ""))
    except ValueError:
        return None
    return result if isfinite(result) else None


def date_iso(value):
    if not value:
        return None
    digits = re.sub(r"\D", "", str(value))
    if len(digits) not in (7, 8):
        return None
    year = int(digits[:-4]) + (1911 if len(digits) == 7 else 0)
    try:
        return date(year, int(digits[-4:-2]), int(digits[-2:])).isoformat()
    except ValueError:
        return None


def period(row, kind):
    if kind == "revenue":
        value = str(row.get("資料年月", ""))
        if re.fullmatch(r"\d{5}", value) and 1 <= int(value[-2:]) <= 12:
            return f"{1911 + int(value[:3])}-{value[-2:]}"
    year = pick(row, ("年度", "Year"))
    quarter = pick(row, ("季別", "Season"))
    if year and quarter and str(year).isdigit() and str(quarter) in "1234" and len(str(quarter)) == 1:
        yr = int(year) + (1911 if int(year) < 1911 else 0)
        return f"{yr:04d}-Q{quarter}"
    return None


FISCAL = {"revenue", "income", "balance"}
MIN_VALID = {
    "revenue": {"revenue": .85, "growth": .80},
    "income": {"eps": .75, "sales": .70, "gross": .65, "net": .65},
    "balance": {"assets": .80, "liabilities": .80, "equity": .65},
    "valuation": {"pe": .40, "pb": .75, "yield": .45},
    "profile": {"shares": .75},
    "trading": {"turnover": .85, "close": .80},
}


def fiscal_end(value):
    if not value:
        return None
    year, part = value.split("-")
    month = int(part[1:]) * 3 if part.startswith("Q") else int(part)
    year = int(year)
    return date(year, month, monthrange(year, month)[1]).isoformat()


def indicator_count(rows, kind, field):
    return sum(field in row["values"] and bool(row["date"]) and
               (kind not in FISCAL or bool(row["period"])) for row in rows.values())


def validate_refresh(kind, current, prior, active):
    """Check per-column coverage, metadata and regressions before replacing a feed."""
    if not current:
        raise ValueError("empty normalized feed")
    older = {code: row for code, row in prior.items() if code in active}
    if len(current) < .85 * len(older):
        raise ValueError("issuer coverage fell below 85% of last valid response")
    for field, floor in MIN_VALID[kind].items():
        received = indicator_count(current, kind, field)
        previous = indicator_count(older, kind, field)
        if received < floor * len(current) or received < .90 * previous:
            raise ValueError(f"{field}: valid dated/period coverage regressed ({received}, previous {previous})")
    for code, row in current.items():
        old = older.get(code, {})
        for field in ("date", "period"):
            if old.get(field) and row.get(field) and row[field] < old[field]:
                raise ValueError(f"{code}: official {field} moved backwards")


def normalize(rows, kind, today, active, minimum=100):
    if not isinstance(rows, list):
        raise ValueError("official response is not a list")
    data = {}
    for row in rows:
        code = str(pick(row, CODE_KEYS) or "").strip()
        if code not in active:
            continue
        if code in data:
            raise ValueError(f"duplicate code {code}")
        stamp = date_iso(pick(row, ("出表日期", "Date", "資料日期")))
        if stamp and stamp > today:
            raise ValueError("future source date")
        metrics = {key: number for key, keys in FIELDS[kind].items()
                   if (number := numerical(pick(row, keys))) is not None}
        cat = pick(row, ("產業別", "Industry"))
        fiscal = period(row, kind)
        if fiscal and fiscal_end(fiscal) > today:
            raise ValueError("future source period")
        if fiscal and stamp and fiscal_end(fiscal) > stamp:
            raise ValueError("report date precedes fiscal period-end")
        data[code] = {"date": stamp, "period": fiscal, "values": metrics}
        if cat is not None:
            data[code]["industry"] = str(cat).strip()
        if kind == "profile":
            data[code]["name"] = str(pick(row, ("公司簡稱", "公司名稱", "CompanyName")) or "").strip()
    if len(data) < minimum or sum(bool(item["values"]) for item in data.values()) < minimum // 2 :
        raise ValueError(f"incomplete {kind} feed: {len(data)} catalog matches")
    dated = sorted({item["date"] for item in data.values() if item["date"]})
    if kind in {"valuation", "trading"} and len(dated) != 1:
        raise ValueError("expected one verified trading date")
    return data


def fetch_profile_csv(url):
    with urlopen(url, timeout=20) as response:
        body = response.read(5_000_001)
    if len(body) > 5_000_000:
        raise ValueError("company roster exceeds size limit")
    return list(csv.DictReader(StringIO(body.decode("utf-8-sig"))))


def collect(root, quotes, today, fetch=get):
    status_path = root / "status.json"
    status = read(status_path, {})
    for market, feeds in FEEDS.items():
        active = quotes["markets"][market]["securities"]
        for name, url in feeds.items():
            path = root / market / (name + ".json")
            prior = read(path, {})
            status_key = market + ":" + name
            attempted = datetime.now(TAIPEI).isoformat(timespec="seconds")
            last_success = status.get(status_key, {}).get("lastSuccessAt") or prior.get("retrieved")
            try:
                current = normalize(fetch_profile_csv(url) if url.endswith('.csv') and fetch is get else fetch(url), name, today, active)
                validate_refresh(name, current, prior.get("rows", {}), active)
                periods = dict(prior.get("yearEndEquity", {}))
                if name == "balance":
                    for code, row in current.items():
                        end = row["period"]
                        equity = row["values"].get("equity")
                        if end and end.endswith("-Q4") and equity is not None:
                            periods.setdefault(end[:4], {})[code] = equity
                snapshot = {"source": url, "rows": current, "yearEndEquity": periods}
                changed = any(prior.get(k) != v for k, v in snapshot.items())
                if changed:
                    replace(path, encode({**snapshot, "retrieved": today}))
                status[status_key] = {"state": "updated" if changed else "unchanged",
                                      "attemptedAt": attempted, "lastSuccessAt": attempted}
                print(market, name, len(current), sorted({key for row in current.values() for key in row["values"]}), flush=True)
            except (OSError, ValueError, KeyError, TypeError) as error:
                status[status_key] = {"state": "retained" if prior.get("rows") else "unavailable",
                                      "attemptedAt": attempted, "lastSuccessAt": last_success, "reason": str(error)[:160]}
                print(market, name, status[status_key]["state"], error, flush=True)
            replace(status_path, encode(status))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    collect(args.root, read(Path("data/tw-quotes.json")), datetime.now(TAIPEI).date().isoformat())


if __name__ == "__main__":
    main()
