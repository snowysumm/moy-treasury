"""Build immutable public year shards and status indexes from the validated archive."""
from collections import defaultdict
from datetime import date, datetime
import gzip
import json

from scripts.market_storage import encode, read, replace, five_years_before, first_month, selection
from scripts.research_history import HISTORY, SPLIT_SOURCE, months
from scripts.update_quotes import TAIPEI

LIMIT = 900_000_000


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
        pending = sorted(ym for ym, status in ledger.get(key, {}).items()
                         if ym in wanted and status.get('pendingFinalSession'))
        completed = bool(wanted and wanted <= covered and current and not pending)
        records[key] = {"name": active_quote.get("name", item.get("name", code) if item else code),
            "market": market, "code": code, "kind": "ETF" if code.startswith("00") else "stock",
            "active": bool(active_quote), "lifecycle": "current-list" if active_quote else (item.get("lifecycle", "historical-unverified") if item else "historical-unverified"),
            "close": active_quote.get("close"), "quoteDay": expected_latest, "watched": item is not None,
            "hasLegacy": bool(item and item.get("legacy")), "first": priced[0] if priced else None,
            "last": priced[-1] if priced else None, "rows": len(values), "years": sorted(partitions),
            "coveredMonths": len(wanted & covered), "targetMonths": len(wanted), "pendingFinalMonths": pending, "complete": completed}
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
                    for ym, value in state.items() if 'message' in value]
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


