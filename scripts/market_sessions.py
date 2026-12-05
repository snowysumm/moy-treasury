"""Exchange-day proof used for incremental refresh and month-end sealing."""
from calendar import monthrange
from datetime import date, timedelta
import re
from urllib.parse import urlencode

DAILY = {
    "TWSE": ("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX", {"type": "ALLBUT0999"}),
    "TPEx": ("https://www.tpex.org.tw/www/zh-tw/afterTrading/otc", {"type": "EW"}),
}
NO_REPORT = re.compile(r"查無(?:符合條件的)?資料|沒有符合條件的資料|無交易資料|休市")


def month_end(month):
    return month.replace(day=monthrange(month.year, month.month)[1])


def last_weekday(month):
    day = month_end(month)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day


def market_days(quotes, end):
    result = {}
    for market, group in quotes.get("markets", {}).items():
        try:
            observed = date.fromisoformat(group["tradeDate"])
        except (KeyError, TypeError, ValueError):
            continue
        if observed <= end:
            result[market] = observed.isoformat()
    return result


def date_is(payload, day):
    value = payload.get("date")
    if not isinstance(value, str):
        return False
    digits = re.sub(r"\D", "", value)
    return digits in {day.strftime("%Y%m%d"), str(day.year - 1911) + day.strftime("%m%d")}


def dated_report(market, day, fetch):
    url, params = DAILY[market]
    formatted = day.strftime("%Y%m%d" if market == "TWSE" else "%Y/%m/%d")
    payload = fetch(url + "?" + urlencode({**params, "date": formatted, "response": "json"}))
    if not isinstance(payload, dict) or not date_is(payload, day):
        return None
    tables = payload.get("tables", [])
    for table in tables if isinstance(tables, list) else []:
        fields = table.get("fields", [])
        recognizable = any("代號" in field for field in fields) and any("收盤" in field for field in fields)
        if recognizable and len(table.get("data") or []) >= 100:
            return True
    if NO_REPORT.search(str(payload.get("stat", ""))) and not any(table.get("data") for table in tables if isinstance(table, dict)):
        return False
    return None


def confirm_final(market, month, official_day, observed, fetch):
    """Return a proven session or None. Empty/ambiguous payloads cannot prove holidays."""
    if not official_day or official_day[:7] <= month.isoformat()[:7]:
        return None
    candidate = last_weekday(month)
    if candidate.isoformat() in observed:
        return candidate.isoformat()
    for _ in range(5):
        if candidate.month != month.month:
            return None
        verification = dated_report(market, candidate, fetch)
        if verification is True:
            return candidate.isoformat()
        if verification is None:
            return None
        candidate -= timedelta(days=1)
        while candidate.weekday() >= 5:
            candidate -= timedelta(days=1)
    return None


def should_refresh(group, status, month, end, official_day, slot):
    last = max(group.get("rows", {}), default="")
    ym = month.isoformat()[:7]
    if month == end.replace(day=1):
        if official_day and official_day[:7] == ym and last >= official_day and (end.weekday() >= 5 or last >= end.isoformat()):
            return False
    elif group.get("closed") and (
        group.get("verifiedFinalSession") or month_end(month) < end.replace(day=1) - timedelta(days=40)
    ):
        # Grandfather deep archived history; verify the current rollover even if an old flag says closed.
        return False
    if group and month < end.replace(day=1) and last >= last_weekday(month).isoformat() and official_day and official_day[:7] > ym and group.get("verifiedFinalSession"):
        return False
    return status.get("slot") != slot or status.get("officialDay") != official_day
