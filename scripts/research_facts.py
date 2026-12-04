"""Collect official public snapshots independently so a broken feed retains its previous value."""
from datetime import datetime, timedelta
import json
import re
from urllib.parse import urlencode

from scripts.research_history import ROOT, UNIVERSE, MIN_MONTH, fetch, number, write_json
from scripts.update_quotes import TAIPEI

TW = "https://openapi.twse.com.tw/v1/"
OTC = "https://www.tpex.org.tw/openapi/v1/"
DIVIDENDS = "https://www.twse.com.tw/exchangeReport/TWT49U"
CHIPS = "https://www.twse.com.tw/rwd/zh/fund/T86"
OTC_CHIPS = OTC + "tpex_3insti_daily_trading"
FEEDS = {
    "TWSE": {"revenue": TW + "opendata/t187ap05_L", "income": TW + "opendata/t187ap06_L_ci",
             "balance": TW + "opendata/t187ap07_L_ci", "valuation": TW + "exchangeReport/BWIBBU_ALL",
             "margin": TW + "exchangeReport/MI_MARGN"},
    "TPEx": {"revenue": OTC + "mopsfin_t187ap05_O", "income": OTC + "mopsfin_t187ap06_O_ci",
             "balance": OTC + "mopsfin_t187ap07_O_ci", "valuation": OTC + "tpex_mainboard_peratio_analysis",
             "margin": OTC + "tpex_mainboard_margin_balance", "institutional": OTC_CHIPS},
}


def metric(values, name, row, field):
    values[name] = number(row.get(field))


def percent(numerator, denominator):
    return round(100 * numerator / denominator, 4) if numerator is not None and denominator else None


def summarize(kind, row):
    values = {}
    if kind == "revenue":
        metric(values, "月營收", row, "營業收入-當月營收")
        metric(values, "營收年增率", row, "營業收入-去年同月增減(%)")
    elif kind == "income":
        metric(values, "每股盈餘", row, "基本每股盈餘（元）")
        sales = number(row.get("營業收入"))
        values["毛利率"] = percent(number(row.get("營業毛利（毛損）淨額")), sales)
        values["營業利益率"] = percent(number(row.get("營業利益（損失）")), sales)
    elif kind == "balance":
        values["負債比率"] = percent(number(row.get("負債總計")), number(row.get("資產總計")))
        metric(values, "存貨", row, "存貨")
    elif kind == "valuation":
        metric(values, "本益比", row, "PEratio" if "PEratio" in row else "PriceEarningRatio")
        metric(values, "股價淨值比", row, "PBratio" if "PBratio" in row else "PriceBookRatio")
    elif kind == "margin":
        metric(values, "融資餘額", row, "融資今日餘額" if "融資今日餘額" in row else "MarginPurchaseBalance")
        metric(values, "融券餘額", row, "融券今日餘額" if "融券今日餘額" in row else "ShortSaleBalance")
    report = row.get("出表日期") or row.get("Date")
    period = row.get("資料年月") or " ".join(filter(None, [row.get("年度") or row.get("Year"),
                                                           row.get("季別") or row.get("Season")]))
    return {"values": values, "reportDate": report, "period": period or None, "observedAt": None}


def collect_dividends(facts, code, latest):
    # Closed years only need to be downloaded once. Current year refreshes on a new trading date.
    entry = facts.setdefault("actions", {"source": DIVIDENDS, "years": {}})
    years = entry["years"]
    for year in range(MIN_MONTH.year, latest.year + 1):
        end = min(latest, latest.replace(year=year, month=12, day=31))
        if years.get(str(year), {}).get("through") == end.isoformat():
            continue
        start = max(MIN_MONTH, end.replace(month=1, day=1))
        url = DIVIDENDS + "?" + urlencode({"response": "json", "startDate": start.strftime("%Y%m%d"),
                                           "endDate": end.strftime("%Y%m%d")})
        try:
            payload = fetch(url)
            if payload["fields"][:2] != ["資料日期", "股票代號"] or len(payload["data"]) < 10:
                raise ValueError("Invalid dividend report")
            events = {}
            for row in payload["data"]:
                if row[1].strip() != code:
                    continue
                y, m, d = map(int, re.findall(r"\d+", row[0]))
                day = datetime(y + 1911, m, d).date()
                if not start <= day <= end or day.isoformat() in events:
                    raise ValueError("Unexpected dividend date")
                events[day.isoformat()] = {"kind": row[6], "cash": number(row[5]) if row[6] == "息" else None}
            if years.get(str(year), {}).get("events", {}).keys() - events.keys():
                raise ValueError("Dividend report lost old rows")
            years[str(year)] = {"through": end.isoformat(), "events": events}
        except (OSError, ValueError, IndexError, KeyError) as error:
            print(f"{code} {year} actions: {error}")


def collect_chips(facts, code, days):
    entry = facts.setdefault("institutional", {"source": CHIPS, "rows": {}})
    rows = entry["rows"]
    for day in days[-15:]:
        if day in rows:
            continue
        try:
            payload = fetch(CHIPS + "?" + urlencode({"response": "json", "date": day.replace("-", ""),
                                                       "selectType": "ALLBUT0999"}))
            if payload["date"] != day.replace("-", "") or not payload["fields"][4].startswith("外陸資買賣超"):
                raise ValueError("Unexpected institutional report")
            row = next((row for row in payload["data"] if row[0].strip() == code), None)
            if row:
                rows[day] = {"外資買賣超": number(row[4]), "投信買賣超": number(row[10]), "自營商買賣超": number(row[11])}
        except (OSError, ValueError, IndexError, KeyError) as error:
            print(f"{code} {day} institutional: {error}")


def main():
    now = datetime.now(TAIPEI).date().isoformat()
    for market, feeds in FEEDS.items():
        symbols = [code for code in UNIVERSE if UNIVERSE[code] == market]
        state = {}
        for code in symbols:
            path = ROOT / f"{code}-facts.json"
            state[code] = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        for kind, url in feeds.items():
            try:
                rows = fetch(url)
                if not isinstance(rows, list) or len(rows) < 100:
                    raise ValueError("Invalid or incomplete snapshot")
                for row in rows:
                    code = row.get("公司代號") or row.get("SecuritiesCompanyCode") or row.get("Code") or row.get("股票代號")
                    if code in state:
                        if kind == "institutional":
                            year, month, day = re.fullmatch(r"(\d{3})(\d{2})(\d{2})", row["Date"]).groups()
                            day = datetime(int(year) + 1911, int(month), int(day)).date().isoformat()
                            if day > now:
                                raise ValueError("Future institutional report")
                            entry = state[code].setdefault(kind, {"source": url, "rows": {}})
                            entry["rows"][day] = {
                                "外資買賣超": number(row["Foreign Investors include Mainland Area Investors (Foreign Dealers excluded)-Difference"]),
                                "投信買賣超": number(row["SecuritiesInvestmentTrustCompanies-Difference"]),
                                "自營商買賣超": number(row["Dealers-Difference"]),
                            }
                            continue
                        next_value = {**summarize(kind, row), "source": url}
                        previous = state[code].get(kind, {})
                        next_value["observedAt"] = previous.get("observedAt")
                        if next_value != previous:
                            next_value["observedAt"] = now
                            state[code][kind] = next_value
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
                print(kind, error)
        for code, facts in state.items():
            history_path = ROOT / f"{code}.json"
            if market == "TWSE" and history_path.exists():
                snapshot = json.loads(history_path.read_text(encoding="utf-8"))
                days = sorted(day for group in snapshot["months"].values() for day in group["rows"])
                latest = datetime.fromisoformat(days[-1]).date()
                collect_dividends(facts, code, latest)
                collect_chips(facts, code, days)
            if facts:
                write_json(ROOT / f"{code}-facts.json", facts)


if __name__ == "__main__":
    main()
