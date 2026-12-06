"""Publish compact market summaries from validated closes, independent of private data."""
import argparse
from collections import defaultdict
from datetime import date, datetime, timedelta
from math import isfinite, log
from pathlib import Path
from statistics import mean

from scripts.market_storage import encode, read, replace
from scripts.screener_sessions import DAILY, ROOT, dates_at, twd_eligible
from scripts.update_quotes import TAIPEI

STATUS = Path("data/workstation-status.json")


def number(value):
    return type(value) in (int, float) and isfinite(value)


def previous(day, schedule):
    current = date.fromisoformat(day)
    while True:
        current -= timedelta(days=1)
        closed = schedule.get(str(current.year))
        if closed is None:
            return None
        if current.weekday() < 5 and current.isoformat()[5:] not in closed:
            return current.isoformat()


def summarize(frame, prior, instruments, ignored):
    counts = {"up": 0, "flat": 0, "down": 0}
    sectors = defaultdict(list)
    changes = {}
    for code, today in frame.items():
        before = prior.get(code)
        if code not in instruments or code in ignored or not (number(today) and number(before)) or min(today, before) <= 0:
            continue
        if abs(log(today / before)) >= log(1.3):
            continue
        change = today / before - 1
        changes[code] = change
        counts["up" if today > before else "down" if today < before else "flat"] += 1
        row = instruments[code]
        if row["kind"] == "stock" and row.get("industry"):
            sectors[row["industry"]].append(change)
    groups = [{"name": name, "count": len(values), "change": mean(values)}
              for name, values in sorted(sectors.items())]
    return counts, groups, changes.get("0050")


def turnover_from_screen(instruments, day):
    eligible = {code: row for code, row in instruments.items() if twd_eligible(code)}
    values = [cell[0] for row in eligible.values()
              if (cell := row["metrics"].get("turnover")) and cell[1] == day and cell[4] == "valid"
              and number(cell[0]) and cell[0] >= 0]
    if len(values) < .8 * len(eligible) or not values:
        return None
    return {"value": sum(values), "count": len(values), "total": len(eligible), "basis": "catalog"}


def build(site, archive=ROOT, attempts=STATUS):
    public = site / "data"
    screener = read(public / "screener.json")
    quotes = read(public / "tw-quotes.json")
    calendar = read(public / "portfolio/calendar.json")["markets"]
    actions = read(public / "market/actions.json", {}).get("events", [])
    venues = {}
    for market, current in quotes["markets"].items():
        roster = {row["code"]: row for row in screener["instruments"] if row["market"] == market}
        files = [day for day in dates_at(archive, market) if day <= current["tradeDate"]][-31:]
        frames = {day: read(archive / market / (day + ".json.gz")) for day in files}
        if current["tradeDate"] not in frames:
            frames[current["tradeDate"]] = {c: q["close"] for c, q in current["securities"].items()}
        money = read(archive / market / "turnover.json", {})
        rows = []
        for day in sorted(frames)[-30:]:
            prev = previous(day, calendar[market])
            blocked = {row["code"] for row in actions if row["market"] == market and row["effectiveDate"] == day}
            counts, sectors, change = summarize(frames[day], frames.get(prev, {}), roster, blocked)
            amount = money.get(day) or turnover_from_screen(roster, day)
            old_amount = money.get(prev) or turnover_from_screen(roster, prev)
            amount_diff = (amount["value"] - old_amount["value"]
                           if amount and old_amount and amount["basis"] == old_amount["basis"] else None)
            rows.append({"day": day, "previous": prev, "breadth": counts, "matched": sum(counts.values()),
                         "total": len(roster), "turnover": amount, "turnoverChange": amount_diff, "sectors": sectors,
                         "benchmark": {"close": frames[day].get("0050"), "change": change,
                                       "previousClose": frames.get(prev, {}).get("0050")} if market == "TWSE" else None})
        venues[market] = {"quoteDay": current["tradeDate"], "updated": current.get("updatedAt"),
                          "quoteSource": current["source"], "archiveSource": DAILY[market][0], "rows": rows}
    catalog = {}
    for row in screener["instruments"]:
        market, code = row["market"], row["code"]
        price = quotes["markets"][market]["securities"].get(code, {}).get("close")
        catalog[market + ":" + code] = {"name": row["name"], "kind": row["kind"], "industry": row["industry"],
            "quoteDay": row["quoteDay"], "close": price, "twd": twd_eligible(code),
            "metrics": {"growth": row["metrics"].get("growth")}}
    out = {"version": 1, "venues": venues, "attempts": read(attempts, {}), "catalog": catalog,
           "sources": screener["sources"]}
    dest = public / "workstation.json"
    replace(dest, encode(out))
    print("Workstation coverage:", {m: (len(v["rows"]), v["rows"][0]["day"], v["rows"][-1]["day"],
                                       v["rows"][-1]["matched"], v["rows"][-1]["total"],
                                       v["rows"][-1]["turnover"] is not None) for m, v in venues.items()},
          dest.stat().st_size, flush=True)


def record(results, path=STATUS):
    stamp = datetime.now(TAIPEI).isoformat(timespec="seconds")
    old = read(path, {})
    for item in results:
        source, state = item.split("=", 1)
        if state in {"success", "failure", "cancelled"}:
            prior = old.get(source, {})
            old[source] = {"attempt": stamp, "state": state,
                           "lastSuccess": stamp if state == "success" else prior.get("lastSuccess")}
    replace(path, encode(old))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path")
    parser.add_argument("results", nargs="*")
    args = parser.parse_args()
    if args.path == "record":
        record(args.results)
    else:
        build(Path(args.path))
