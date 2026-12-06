"""Rolling official market-wide closing snapshots for descriptive price statistics."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import gzip
from math import log, sqrt
from pathlib import Path
from statistics import pstdev
from urllib.error import HTTPError
from urllib.parse import urlencode

from scripts.market_history import get
from scripts.market_sessions import DAILY, NO_REPORT, date_is
from scripts.market_storage import CODE, encode, read, replace
from scripts.screener_collect import numerical

ROOT = Path("data/screener-sessions")
WINDOW = 60
FLOOR = {"TWSE": 850, "TPEx": 650}
CODE_FIELDS = {"證券代號", "股票代號", "代號"}
CLOSE_FIELDS = {"收盤價", "收盤"}


def twd_eligible(code):
    """Official foreign-currency ETF suffixes; do not add them to TWD amounts."""
    return not (code.startswith("00") and code[-1] in "KMSCV")


def parse(payload, market, day, floor=None, turnover=None):
    if not isinstance(payload, dict):
        raise ValueError("invalid market report")
    tables = payload.get("tables", [])
    if not isinstance(tables, list):
        raise ValueError("invalid official tables")
    if not date_is(payload, day):
        raise ValueError("unconfirmed trading date")
    matches = []
    for table in tables:
        fields = [f.replace(" ", "") for f in table.get("fields", [])]
        codes = [i for i, f in enumerate(fields) if f in CODE_FIELDS]
        closes = [i for i, f in enumerate(fields) if f in CLOSE_FIELDS]
        if len(codes) == len(closes) == 1:
            money = [i for i, f in enumerate(fields) if f in {"成交金額", "成交金額(元)", "成交金額（元）"}]
            matches.append((table.get("data") or [], codes[0], closes[0], money[0] if len(money) == 1 else None))
    if not any(t.get("data") for t in tables) and NO_REPORT.search(str(payload.get("stat", ""))):
        return None
    if len(matches) != 1:
        raise ValueError("cannot identify the whole-market close table uniquely")
    table, code_at, close_at, money_at = matches[0]
    amounts, eligible = [], 0
    found, rows = set(), {}
    for row in table:
        code = str(row[code_at]).strip()
        if not CODE.fullmatch(code):
            continue
        if code in found:
            raise ValueError(f"duplicate code {code}")
        found.add(code)
        if twd_eligible(code):
            eligible += 1
            if turnover is not None and money_at is not None:
                value = numerical(row[money_at])
                if value is not None and value >= 0:
                    amounts.append(value)
        close = numerical(row[close_at])
        if close is not None and close > 0:
            rows[code] = close
    if len(rows) < (FLOOR[market] if floor is None else floor) or len(rows) < .8 * len(found):
        raise ValueError(f"incomplete closes: {len(rows)}/{len(found)}")
    if turnover is not None and amounts and len(amounts) >= .8 * eligible:
        turnover.update(value=sum(amounts), count=len(amounts), total=eligible, basis="report")
    return rows


def url_for(market, name):
    url, other = DAILY[market]
    day = date.fromisoformat(name)
    stamp = day.strftime("%Y%m%d" if market == "TWSE" else "%Y/%m/%d")
    return url + "?" + urlencode({**other, "date": stamp, "response": "json"})


def days_back(end):
    for gap in range(100):
        day = end - timedelta(days=gap)
        if day.weekday() < 5:
            yield day.isoformat()


def dates_at(root, market):
    return sorted(p.name[:10] for p in (root / market).glob("????-??-??.json.gz"))


def archive_market(root, market, end, budget, fetch=get):
    folder = root / market
    ledger = folder / "status.json"
    status = read(ledger, {})
    money_file = folder / "turnover.json"
    money = read(money_file, {})
    existing = set(dates_at(root, market))
    request_count = 0
    good = 0
    for name in days_back(end):
        if name in existing:
            good += 1
        elif status.get(name) is None or status[name]["state"] != "closed":
            if request_count >= budget:
                break
            request_count += 1
            try:
                amount = {}
                rows = parse(fetch(url_for(market, name)), market, date.fromisoformat(name), turnover=amount)
                if rows is None:
                    status[name] = {"state": "closed"}
                else:
                    path = folder / (name + ".json.gz")
                    replace(path, gzip.compress(encode(rows), compresslevel=6, mtime=0))
                    if amount:
                        money[name] = amount
                        replace(money_file, encode({d: money[d] for d in sorted(money)[-WINDOW:]}))
                    status.pop(name, None)
                    existing.add(name)
                    good += 1
                    print(market, name, len(rows), flush=True)
            except (OSError, ValueError, IndexError, TypeError) as error:
                status[name] = {"state": "pending", "reason": str(error)[:120]}
                print(market, name, status[name]["reason"], flush=True)
                if isinstance(error, HTTPError) and error.code in {403, 429}:
                    break
            finally:
                replace(ledger, encode(status))
        if good >= WINDOW:
            break
    # Prune only once a full replacement rolling archive exists.
    if len(existing) > WINDOW:
        for name in sorted(existing)[:-WINDOW]:
            (folder / (name + ".json.gz")).unlink()
    return len(dates_at(root, market))


def observations(root, market, end):
    status = read(root / market / "status.json", {})
    dates = [day for day in dates_at(root, market) if day <= end][-WINDOW:]
    if not dates or dates[-1] != end:
        return dates, []
    tail = []
    seen = set(dates)
    for day in days_back(date.fromisoformat(end)):
        if day in seen:
            tail.append(day)
        elif status.get(day, {}).get("state") != "closed":
            break
    return dates, list(reversed(tail))


def make_stats(root, quotes):
    result = {"markets": {}, "records": {}, "basis": "raw-close-unadjusted"}
    sessions = {}
    for market, item in quotes["markets"].items():
        end = item["tradeDate"]
        dates, tail = observations(root, market, end)
        sessions[market] = {day: read(root / market / (day + ".json.gz")) for day in tail[-21:]}
        result["markets"][market] = {"reports": len(dates), "first": dates[0] if dates else None,
                                      "last": dates[-1] if dates else None, "contiguous": len(tail), "source": DAILY[market][0]}
    reference = dict(sessions.get("TWSE", {}))
    # TPEx may publish ahead of TWSE. Read exact archived benchmark dates when available.
    if "TPEx" in sessions:
        for day in sessions["TPEx"]:
            path = root / "TWSE" / (day + ".json.gz")
            if day not in reference and path.exists():
                reference[day] = read(path)
    for market, book in sessions.items():
        if len(book) != 21:
            continue
        days = list(book)
        benchmark = [reference.get(day, {}).get("0050") for day in days]
        benchmark_ok = None not in benchmark and all(abs(log(b / a)) < log(1.3) for a, b in zip(benchmark, benchmark[1:]))
        for code in quotes["markets"][market]["securities"]:
            series = [book[day].get(code) for day in days]
            if None in series:
                continue
            returns = [log(b / a) for a, b in zip(series, series[1:])]
            if any(abs(r) >= log(1.3) for r in returns):
                continue
            momentum = series[-1] / series[0] - benchmark[-1] / benchmark[0] if benchmark_ok else None
            result["records"][market + ":" + code] = {"asOf": days[-1], "start": days[0], "momentum": momentum,
                                                       "volatility": pstdev(returns) * sqrt(252)}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--budget", type=int, default=4)
    args = parser.parse_args()
    if not 1 <= args.budget <= 90:
        parser.error("budget per venue must be 1–90")
    feed = read(Path("data/tw-quotes.json"))
    with ThreadPoolExecutor(max_workers=2) as pool:
        work = {m: pool.submit(archive_market, ROOT, m, date.fromisoformat(d["tradeDate"]), args.budget)
                for m, d in feed["markets"].items()}
        for market, job in work.items():
            print(market, "retained sessions:", job.result(), flush=True)


if __name__ == "__main__":
    main()
