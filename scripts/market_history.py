"""Refresh selected monthly histories through official exchange feeds."""
import argparse
from datetime import date, datetime, timedelta
import gzip
import json
from pathlib import Path
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scripts.market_publish import prepare
from scripts.market_storage import encode, read, replace, five_years_before, first_month, selection
from scripts.research_history import HISTORY, months, parse_month
from scripts.update_quotes import TAIPEI

ARCHIVE = Path("data/market-history")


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
