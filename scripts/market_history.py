"""Archive exchange daily tables in bounded, resumable batches and build Pages shards."""
import argparse
from collections import defaultdict
from datetime import date, datetime, timedelta
import gzip
import json
import math
from pathlib import Path
import re
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scripts.update_quotes import TAIPEI

ARCHIVE = Path("data/market-archive")
SOURCES = {
    "TWSE": "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX",
    "TPEx": "https://www.tpex.org.tw/www/zh-tw/afterTrading/otc",
}
CODE = re.compile(r"(?:[1-9][0-9]{3}[A-Z]?|00[0-9]{2,4}[A-Z]?)")
EMPTY = {"", "-", "--", "---", "----", "N/A", "不適用"}
FLOOR = {"TWSE": 800, "TPEx": 600}
LIMIT = 900_000_000
COLS = {
    "code": {"證券代號", "股票代號", "代號"},
    "name": {"證券名稱", "股票名稱", "名稱"},
    "open": {"開盤價", "開盤"}, "high": {"最高價", "最高"},
    "low": {"最低價", "最低"}, "close": {"收盤價", "收盤"},
    "volume": {"成交股數", "成交股數(股)", "成交量(股)", "成交仟股", "成交千股", "成交張數"},
}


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


def trading_day(value):
    clean = re.sub(r"[^0-9]", "", str(value))
    if len(clean) == 7:
        return date(int(clean[:3]) + 1911, int(clean[3:5]), int(clean[5:]))
    if len(clean) == 8:
        return date(int(clean[:4]), int(clean[4:6]), int(clean[6:]))
    raise ValueError("missing or invalid exchange date")


def number(value, volume=False):
    text = str(value).strip().replace(",", "")
    if text in EMPTY:
        return None
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", text):
        raise ValueError("invalid quote value")
    result = float(text)
    if not math.isfinite(result) or (volume and not result.is_integer()):
        raise ValueError("invalid quote magnitude")
    return int(result) if volume else result


def columns(fields):
    fields = [x.replace(" ", "").replace("（", "(").replace("）", ")") for x in fields]
    result = {}
    for key, aliases in COLS.items():
        matches = [i for i, text in enumerate(fields) if text in aliases]
        if len(matches) != 1:
            return None
        result[key] = matches[0]
    return result, 1000 if fields[result["volume"]] in {"成交仟股", "成交千股", "成交張數"} else 1


def parse(payload, market, day, minimum=None):
    if not isinstance(payload, dict):
        raise ValueError("unexpected envelope")
    tables = payload.get("tables")
    if not isinstance(tables, list):
        tables = [payload]
    candidates = [(t, columns(t.get("fields", []))) for t in tables if isinstance(t, dict)]
    candidates = [(t, c) for t, c in candidates if c]
    if not candidates:
        message = str(payload.get("stat", ""))
        if re.search(r"查無(?:符合條件的)?資料|沒有符合條件的資料|無交易資料", message) and not any(t.get("data") for t in tables if isinstance(t, dict)):
            return None
        raise ValueError("official OHLCV table not found")
    if len(candidates) != 1:
        raise ValueError("ambiguous OHLCV tables")
    table, (fields, scale) = candidates[0]
    reported = payload.get("date") or table.get("date")
    if not reported:
        title = str(table.get("title", ""))
        match = re.search(r"\d{3,4}年\d{1,2}月\d{1,2}日", title)
        if match:
            digits = re.findall(r"\d+", match.group())
            reported = digits[0] + digits[1].zfill(2) + digits[2].zfill(2)
    if trading_day(reported) != day:
        raise ValueError("response trading date differs")
    rows = {}
    for line in table.get("data") or []:
        code = str(line[fields["code"]]).strip()
        if not CODE.fullmatch(code):
            continue
        name = str(line[fields["name"]]).strip()
        if not name or code in rows:
            raise ValueError("empty name or duplicate security")
        o, h, l, c = (number(line[fields[key]]) for key in ("open", "high", "low", "close"))
        volume = number(line[fields["volume"]], True)
        if any(p is not None and p <= 0 for p in (o, h, l, c)):
            raise ValueError("nonpositive price")
        if None not in (o, h, l, c) and not l <= min(o, c) <= max(o, c) <= h:
            raise ValueError("invalid OHLC range")
        rows[code] = [name, o, h, l, c, None if volume is None else volume * scale]
    if len(rows) < (minimum if minimum is not None else FLOOR[market]) or sum(r[4] is not None for r in rows.values()) < len(rows) * .80:
        raise ValueError(f"incomplete day: {len(rows)} matching rows")
    return rows


def url_for(market, day):
    if market == "TWSE":
        params = {"date": day.strftime("%Y%m%d"), "type": "ALLBUT0999", "response": "json"}
    else:
        params = {"date": day.strftime("%Y/%m/%d"), "response": "json"}
    return SOURCES[market] + "?" + urlencode(params)


def weekdays(start, end):
    while start <= end:
        if start.weekday() < 5:
            yield start.isoformat()
        start += timedelta(days=1)


def five_years_before(end):
    try:
        return end.replace(year=end.year - 5)
    except ValueError:
        return end.replace(year=end.year - 5, day=28)


def update(archive, start, end, budget, fetch=get, now=None):
    now = now or datetime.now(TAIPEI)
    if start > end or end > now.date() or not 1 <= budget <= 30:
        raise ValueError("invalid date range or per-market request budget")
    ledger_file = archive / "status.json"
    ledger = read(ledger_file, {})
    days = list(weekdays(start, end))
    for market in SOURCES:
        current = ledger.setdefault(market, {})
        remaining = budget
        # Prioritize today's/recent missing sessions, then unseen history, then retries.
        latest = days[-5:][::-1]
        older = days[:-5]
        ranked = latest + [d for d in older if d not in current] + [d for d in older if d in current]
        for day in ranked:
            previous = current.get(day, {})
            path = archive / market / (day + ".json.gz")
            if path.exists() or previous.get("state") == "noReport":
                continue
            if previous.get("retryAfter", "") > now.isoformat():
                continue
            if remaining < 1:
                break
            remaining -= 1
            target = date.fromisoformat(day)
            try:
                rows = parse(fetch(url_for(market, target)), market, target)
                if rows is not None:
                    replace(path, gzip.compress(encode(rows), compresslevel=6, mtime=0))
                    current.pop(day, None)
                    print(f"{market} {day}: {len(rows)} rows", flush=True)
                    continue
                if previous.get("state") == "empty" and now.date() - target >= timedelta(days=7):
                    current[day] = {"state": "noReport", "observedAt": now.isoformat()}
                else:
                    current[day] = {"state": "empty", "observedAt": now.isoformat(),
                                    "retryAfter": (now + timedelta(days=1)).isoformat()}
                print(f"{market} {day}: {current[day]['state']}", flush=True)
            except (OSError, ValueError, TypeError, KeyError, IndexError) as error:
                delays = timedelta(hours=12 if isinstance(error, HTTPError) and error.code == 429 else 3)
                current[day] = {"state": "failed", "observedAt": now.isoformat(),
                                "retryAfter": (now + delays).isoformat(),
                                "message": str(error)[:180]}
                print(f"{market} {day}: {error}", flush=True)
                if isinstance(error, HTTPError) and error.code in {429, 403}:
                    break
        replace(ledger_file, encode(ledger))


def prepare(archive, dest, root, end):
    # Immutable exchange-day archives are the source of truth. Symbol/year shards are disposable.
    catalog = {}
    active = set()
    quotes = read(root / "data/tw-quotes.json", {"markets": {}})
    for market, group in quotes["markets"].items():
        for code, item in group["securities"].items():
            active.add((market, code))
            catalog[market, code] = item["name"]
    rows = defaultdict(dict)
    seen_days = {market: set() for market in SOURCES}
    archive_rows = 0
    for market in SOURCES:
        for path in sorted((archive / market).glob("????-??-??.json.gz")):
            day = path.name[:10]
            if date.fromisoformat(day) > end:
                raise ValueError("future session in archive")
            values = read(path)
            for code, (name, *quote) in values.items():
                if not CODE.fullmatch(code):
                    raise ValueError("invalid archived symbol")
                if (market, code) not in active:
                    catalog[market, code] = name
                rows[market, code][day] = quote
            archive_rows += len(values)
            seen_days[market].add(day)
    # Keep the already published four histories, with their original venue and volume precision.
    for path in (root / "data/research").glob("*.json"):
        value = read(path)
        if not isinstance(value, dict) or "months" not in value:
            continue
        market, code = value["market"], value["code"]
        catalog.setdefault((market, code), code)
        for month in value["months"].values():
            for day, quote in month["rows"].items():
                if date.fromisoformat(day) <= end:
                    rows[market, code].setdefault(day, quote)
    start = five_years_before(end)
    expected = set(weekdays(start, end))
    ledger = read(archive / "status.json", {})
    markets = {}
    for market, sessions in seen_days.items():
        states = ledger.get(market, {})
        relevant = {d: s for d, s in states.items() if d in expected and d not in sessions}
        no_report = {d for d, s in relevant.items() if s["state"] == "noReport"}
        markets[market] = {"reportDays": len(sessions & expected), "noReportDays": len(no_report),
                           "pendingDays": len(expected - sessions - no_report),
                           "failures": [[d, s.get("message"), s.get("observedAt")] for d, s in sorted(relevant.items(), reverse=True)
                                        if s["state"] == "failed"][:10]}
    records = {}
    total_bytes = total_rows = 0
    for (market, code), name in sorted(catalog.items()):
        values = rows[market, code]
        partitions = defaultdict(list)
        valid = []
        for day, quote in sorted(values.items()):
            partitions[day[:4]].append([day, *quote])
            if quote[3] is not None:
                valid.append(day)
        for year, series in partitions.items():
            data = gzip.compress(encode(series), compresslevel=6, mtime=0)
            replace(dest / market / code / (year + ".json.gz"), data)
            total_bytes += len(data)
        total_rows += len(values)
        records[f"{market}:{code}"] = {"name": name, "market": market, "code": code,
            "kind": "ETF" if code.startswith("00") else "stock",
            "active": (market, code) in active, "lifecycle": "current-list" if (market, code) in active else "historical-unverified",
            "first": valid[0] if valid else None, "last": valid[-1] if valid else None,
            "rows": len(values), "years": sorted(partitions),
            "complete": bool(valid and not markets[market]["pendingDays"]),
            "actionFile": None}
    instruments = [r for r in records.values() if r["active"]]
    def coverage(items):
        return {"total": len(items), "withHistory": sum(bool(x["first"]) for x in items),
                "complete": sum(x["complete"] for x in items)}
    counts = {"all": coverage(instruments), **{m: coverage([x for x in instruments if x["market"] == m]) for m in SOURCES},
              "ETF": coverage([x for x in instruments if x["kind"] == "ETF"])}
    # Schema supports authoritative effective dates and links; unknown actions remain absent.
    actions = {"version": 1, "eventFields": ["market", "code", "effectiveDate", "kind", "cashPerShare",
                "shareRatio", "publicationDate", "source"], "types": ["cashDividend", "stockDividend",
                "split", "reverseSplit", "capitalReduction", "listing", "delisting", "transfer"],
                "events": [{"market": "TWSE", "code": "0050", "effectiveDate": "2025-06-18", "kind": "split",
                    "shareRatio": 4, "source": "https://www.twse.com.tw/zh/ETFortune/announcement?company=A00005&date=20250617&fund=0050&seq=1&type=other"}]}
    # Always publish the index last so consumers see only complete builds.
    index = {"version": 1, "from": start.isoformat(), "through": end.isoformat(), "sources": SOURCES,
             "markets": markets, "coverage": counts, "records": records,
             "first": min((r["first"] for r in records.values() if r["first"]), default=None),
             "last": max((r["last"] for r in records.values() if r["last"]), default=None),
             "archiveRows": archive_rows, "rows": total_rows, "bytes": total_bytes,
             "archiveBytes": sum(p.stat().st_size for p in archive.rglob("*.json.gz")),
             "updatedAt": datetime.now(TAIPEI).isoformat(timespec="seconds")}
    if total_bytes > LIMIT:
        raise ValueError("market shards exceed the Pages size budget")
    replace(dest / "actions.json", encode(actions))
    replace(dest / "index.json", encode(index))
    print(json.dumps({k: index[k] for k in ("coverage", "first", "last", "archiveRows", "rows", "bytes", "archiveBytes")}), flush=True)
    return index


def main():
    today = datetime.now(TAIPEI).date()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["update", "build"])
    parser.add_argument("--start", type=date.fromisoformat)
    parser.add_argument("--end", type=date.fromisoformat, default=today - timedelta(days=1))
    parser.add_argument("--budget", type=int, default=10)
    parser.add_argument("--archive", type=Path, default=ARCHIVE)
    parser.add_argument("--dest", type=Path, default=Path("site/data/market"))
    args = parser.parse_args()
    if args.mode == "update":
        # Separate budgets prevent one outage from starving the other exchange.
        update(args.archive, args.start or five_years_before(args.end), args.end, args.budget)
    else:
        if args.end > today:
            parser.error("end cannot be in the future")
        prepare(args.archive, args.dest, Path.cwd(), args.end)


if __name__ == "__main__":
    main()
