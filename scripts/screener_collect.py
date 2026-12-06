"""Fetch and normalize free exchange snapshots. Each feed stays independently recoverable."""
import argparse
import csv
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
        data[code] = {"date": stamp, "period": period(row, kind), "values": metrics}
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
    for market, feeds in FEEDS.items():
        active = quotes["markets"][market]["securities"]
        for name, url in feeds.items():
            path = root / market / (name + ".json")
            prior = read(path, {})
            try:
                current = normalize(fetch_profile_csv(url) if url.endswith('.csv') and fetch is get else fetch(url), name, today, active)
                if prior and len(current) < .85 * len(prior["rows"]):
                    raise ValueError("coverage fell below 85% of last valid response")
                for code, row in current.items():
                    old = prior.get("rows", {}).get(code, {})
                    if ((old.get("date") and row["date"] and old["date"] > row["date"]) or
                        (old.get("period") and row["period"] and old["period"] > row["period"])):
                        raise ValueError("provider returned an older date or period")
                periods = dict(prior.get("yearEndEquity", {}))
                if name == "balance":
                    for code, row in current.items():
                        end = row["period"]
                        equity = row["values"].get("equity")
                        if end and end.endswith("-Q4") and equity is not None:
                            periods.setdefault(end[:4], {})[code] = equity
                snapshot = {"source": url, "rows": current, "yearEndEquity": periods}
                if any(prior.get(k) != v for k, v in snapshot.items()):
                    replace(path, encode({**snapshot, "retrieved": today}))
                print(market, name, len(current), sorted({key for row in current.values() for key in row["values"]}), flush=True)
            except (OSError, ValueError, KeyError, TypeError) as error:
                print(market, name, "retaining last validated feed:", error, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    collect(args.root, read(Path("data/tw-quotes.json")), datetime.now(TAIPEI).date().isoformat())


if __name__ == "__main__":
    main()
