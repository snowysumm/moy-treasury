"""V0.7: collect selected monthly histories and publish on-demand year shards."""
import argparse
from collections import defaultdict
from datetime import date, datetime, timedelta
import gzip
import json
from pathlib import Path
import re
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scripts.research_history import HISTORY, SPLIT_SOURCE, months, parse_month
from scripts.update_quotes import TAIPEI

ARCHIVE = Path("data/market-history")
CODE = re.compile(r"(?:[1-9][0-9]{3}[A-Z]?|00[0-9]{2,4}[A-Z]?)")
LIMIT = 900_000_000

def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()


def replace(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    try:
        temporary.write_bytes(data)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def read(path, default=None):
    if not path.exists():
        return default
    raw = path.read_bytes()
    return json.loads(gzip.decompress(raw) if path.suffix == ".gz" else raw)


def get(url, sleep=time.sleep):
    for attempt in range(3):
        sleep(2 if attempt == 0 else 8 * attempt)
        try:
            request = Request(url, headers={"Accept": "application/json", "User-Agent": "Moys-Treasury/0.7"})
            with urlopen(request, timeout=18) as response:
                content = response.read(20_000_001)
            if len(content) > 20_000_000:
                raise ValueError("response exceeds 20 MB")
            return json.loads(content)
        except HTTPError as error:
            if error.code not in {429, 500, 502, 503, 504} or attempt == 2:
                raise
            delay = error.headers.get("Retry-After", "")
            if delay.isdecimal():
                if int(delay) > 60:
                    raise
                sleep(int(delay))
            elif delay:
                # A date-valued Retry-After may extend beyond this job.
                raise
        except (OSError, ValueError):
            if attempt == 2:
                raise


def five_years_before(end):
    try:
        return end.replace(year=end.year - 5)
    except ValueError:
        return end.replace(year=end.year - 5, day=28)



def selection(root):
    data = read(root / "data/research-watchlist.json")
    result = {}
    if data["version"] != 1:
        raise ValueError("unsupported watchlist version")
    for item in data["instruments"]:
        code, market = item["code"], item["market"]
        key = (market, code)
        if market not in HISTORY or not isinstance(code, str) or not CODE.fullmatch(code) or key in result:
            raise ValueError("invalid or duplicate watchlist market identity")
        if item.get("listedOn"):
            date.fromisoformat(item["listedOn"])
        result[key] = item
    return result


def first_month(item, end):
    start = five_years_before(end)
    if item.get("listedOn"):
        start = max(start, date.fromisoformat(item["listedOn"]))
    return start.replace(day=1)


def month_url(market, code, month):
    params = ({"date": month.strftime("%Y%m%d"), "stockNo": code} if market == "TWSE"
              else {"date": month.strftime("%Y/%m/%d"), "code": code})
    return HISTORY[market] + "?" + urlencode({**params, "response": "json"})


def update(archive, root, end, budget, fetch=get, now=None, only=None):
    now = now or datetime.now(TAIPEI)
    if end > now.date() or not 1 <= budget <= 180:
        raise ValueError("invalid date or request budget")
    watch = selection(root)
    if only and only not in {code for _, code in watch}:
        raise ValueError("symbol is not on the research watchlist")
    ledger_file = archive / "status.json"
    ledger = read(ledger_file, {})
    cooldowns = ledger.setdefault("_marketCooldowns", {})
    blocked = set()
    for market in HISTORY:
        if cooldowns.get(market, "") > now.isoformat():
            print(f"{market}: cooling down until {cooldowns[market]}", flush=True)
            continue
        if market in cooldowns:
            del cooldowns[market]
            replace(ledger_file, encode(ledger))
        queue = []
        for (venue, code), item in watch.items():
            if venue != market or item.get("legacy") or (only and code != only):
                continue
            key = market + ":" + code
            state = ledger.setdefault(key, {})
            for distance, month in enumerate(reversed(list(months(first_month(item, end), end)))):
                ym = month.strftime("%Y-%m")
                path = archive / market / code / (ym + ".json.gz")
                old = read(path, {})
                # Legacy cohorts have their own collector. Non-legacy closed months are immutable.
                if old.get("closed") or old.get("checkedThrough", "") >= end.isoformat():
                    continue
                if state.get(ym, {}).get("retryAfter", "") > now.isoformat():
                    continue
                queue.append((distance, code, month, path, old, state))
        for _, code, month, path, old, state in sorted(queue, key=lambda entry: entry[:2])[:budget]:
            ym = month.strftime("%Y-%m")
            try:
                rows = parse_month(fetch(month_url(market, code, month)), market, code, month, now.date())
                rows = {d: r for d, r in rows.items() if d <= end.isoformat()}
                if not rows:
                    raise ValueError("no official trading rows for this month")
                previous = old.get("rows", {})
                if previous.keys() - rows.keys() or any(
                    before is not None and after is None
                    for day, quote in previous.items()
                    for before, after in zip(quote, rows[day])
                ):
                    raise ValueError("response lost previously validated sessions or fields")
                group = {"closed": month < end.replace(day=1), "checkedThrough": end.isoformat(), "rows": rows}
                replace(path, gzip.compress(encode(group), compresslevel=6, mtime=0))
                state.pop(ym, None)
                print(f"{market} {code} {ym}: {len(rows)} rows", flush=True)
            except (OSError, ValueError, TypeError, KeyError, IndexError) as error:
                restricted = isinstance(error, HTTPError) and error.code in {307, 403, 429}
                state[ym] = {"observedAt": now.isoformat(), "retryAfter": (now + timedelta(hours=12 if restricted else 3)).isoformat(),
                             "message": str(error)[:160]}
                print(f"{market} {code} {ym}: {error}", flush=True)
                if restricted:
                    cooldowns[market] = (now + timedelta(hours=12)).isoformat()
                    blocked.add(market)
                    break
            finally:
                replace(ledger_file, encode(ledger))
    return blocked


def prepare(archive, dest, root, end):
    watch = selection(root)
    quotes = read(root / "data/tw-quotes.json")
    catalog = {(m, c): {"name": item["name"], "close": item["close"], "tradeDate": group["tradeDate"]}
               for m, group in quotes["markets"].items() for c, item in group["securities"].items()}
    ledger = read(archive / "status.json", {})
    records = {}
    total_bytes = total_rows = 0
    for (market, code) in sorted(catalog.keys() | watch.keys()):
        key = market + ":" + code
        item = watch.get((market, code))
        groups = {}
        if item and item.get("legacy"):
            old = read(root / "data/research" / (code + ".json"), {})
            if old and (old["code"], old["market"]) != (code, market):
                raise ValueError("legacy market identity differs")
            groups = old.get("months", {})
        elif item:
            groups = {p.name[:7]: read(p) for p in (archive / market / code).glob("????-??.json.gz")}
        values = {}
        for ym, group in groups.items():
            for day, quote in group["rows"].items():
                if day[:7] != ym or day in values:
                    raise ValueError("invalid/duplicate date in persistent archive")
                if date.fromisoformat(day) <= end:
                    values[day] = quote
        partitions = defaultdict(list)
        priced = []
        for day, quote in sorted(values.items()):
            if len(quote) != 5:
                raise ValueError("archive quote has incorrect width")
            o, h, l, c, volume = quote
            prices = (o, h, l, c)
            if (any(x is not None and (type(x) not in (int, float) or not 0 < x < float("inf")) for x in prices)
                    or (volume is not None and (type(volume) is not int or volume < 0))
                    or (None not in prices and not l <= min(o, c) <= max(o, c) <= h)):
                raise ValueError("archive OHLCV validation failed")
            partitions[day[:4]].append([day, *quote])
            if quote[3] is not None:
                priced.append(day)
        for year, series in partitions.items():
            data = gzip.compress(encode(series), compresslevel=6, mtime=0)
            replace(dest / market / code / (year + ".json.gz"), data)
            total_bytes += len(data)
        total_rows += len(values)
        wanted = {m.strftime("%Y-%m") for m in months(first_month(item, end), end)} if item else set()
        covered = {d[:7] for d in priced}
        active_quote = catalog.get((market, code), {})
        expected_latest = active_quote.get("tradeDate")
        # A month count alone cannot prove daily completeness. Require a recent official close too.
        current = bool(priced and expected_latest and priced[-1] >= min(end.isoformat(), expected_latest))
        completed = bool(wanted and wanted <= covered and current)
        records[key] = {"name": active_quote.get("name", item.get("name", code) if item else code),
            "market": market, "code": code, "kind": "ETF" if code.startswith("00") else "stock",
            "active": bool(active_quote), "lifecycle": "current-list" if active_quote else (item.get("lifecycle", "historical-unverified") if item else "historical-unverified"),
            "close": active_quote.get("close"), "quoteDay": expected_latest, "watched": item is not None,
            "hasLegacy": bool(item and item.get("legacy")), "first": priced[0] if priced else None,
            "last": priced[-1] if priced else None, "rows": len(values), "years": sorted(partitions),
            "coveredMonths": len(wanted & covered), "targetMonths": len(wanted), "complete": completed}
    instruments = [r for r in records.values() if r["active"]]
    def coverage(items):
        return {"total": len(items), "watched": sum(x["watched"] for x in items),
                "withHistory": sum(bool(x["first"]) for x in items), "complete": sum(x["complete"] for x in items)}
    counts = {"all": coverage(instruments), "research": coverage([r for r in records.values() if r["watched"]]),
              **{m: coverage([x for x in instruments if x["market"] == m]) for m in HISTORY},
              "ETF": coverage([x for x in instruments if x["kind"] == "ETF"])}
    markets = {}
    for market in HISTORY:
        subset = [r for r in records.values() if r["market"] == market and r["watched"]]
        failures = [[key.split(":")[1], ym, value["message"], value["observedAt"]]
                    for key, state in ledger.items() if key.startswith(market + ":")
                    for ym, value in state.items()]
        markets[market] = {"pendingMonths": sum(x["targetMonths"] - x["coveredMonths"] for x in subset),
                           "failures": sorted(failures, key=lambda x: x[-1], reverse=True)[:12]}
    actions = {"version": 1, "eventFields": ["market", "code", "effectiveDate", "kind", "cashPerShare",
                "shareRatio", "publicationDate", "source"], "types": ["cashDividend", "stockDividend",
                "split", "reverseSplit", "capitalReduction", "listing", "delisting", "transfer"],
                "events": [{"market": "TWSE", "code": "0050", "effectiveDate": "2025-06-18", "kind": "split",
                    "shareRatio": 4, "source": SPLIT_SOURCE}]}
    index = {"version": 1, "from": five_years_before(end).isoformat(), "through": end.isoformat(), "sources": HISTORY,
             "markets": markets, "coverage": counts, "records": {key: r for key, r in records.items() if r["watched"]},
             "first": min((r["first"] for r in records.values() if r["first"]), default=None),
             "last": max((r["last"] for r in records.values() if r["last"]), default=None),
             "rows": total_rows, "bytes": total_bytes,
             "archiveBytes": sum(p.stat().st_size for p in archive.rglob("*.json.gz")),
             "updatedAt": datetime.now(TAIPEI).isoformat(timespec="seconds")}
    if total_bytes > LIMIT:
        raise ValueError("market shards exceed the Pages size budget")
    replace(dest / "actions.json", encode(actions))
    replace(dest / "index.json", encode(index))
    print(json.dumps({k: index[k] for k in ("coverage", "first", "last", "rows", "bytes", "archiveBytes", "markets")}), flush=True)
    return index


def main():
    today = datetime.now(TAIPEI).date()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["update", "build"])
    parser.add_argument("--code")
    parser.add_argument("--end", type=date.fromisoformat, default=today)
    parser.add_argument("--budget", type=int, default=12)
    parser.add_argument("--archive", type=Path, default=ARCHIVE)
    parser.add_argument("--dest", type=Path, default=Path("site/data/market"))
    args = parser.parse_args()
    if args.end > today:
        parser.error("end cannot be in the future")
    if args.mode == "update":
        update(args.archive, Path.cwd(), args.end, args.budget, only=args.code)
    else:
        prepare(args.archive, args.dest, Path.cwd(), args.end)


if __name__ == "__main__":
    main()
