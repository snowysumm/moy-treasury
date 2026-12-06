"""Join validated public sources, publish dated metrics, and report coverage."""
import argparse
from calendar import monthrange
from datetime import date, datetime, timedelta
from pathlib import Path

from scripts.market_storage import encode, read, replace
from scripts.screener_collect import FEEDS, ROOT
from scripts.update_quotes import TAIPEI
from scripts.screener_sessions import ROOT as SESSION_ROOT, make_stats

AGES = {"revenue": 65, "income": 155, "balance": 155, "valuation": 7, "trading": 7,
        "history": 7, "profile": 45}
METRICS = ("revenue", "growth", "eps", "roe", "margin", "debt", "pe", "pb", "yield",
           "cap", "turnover", "momentum", "volatility")


def period_end(period):
    if not period:
        return None
    year, part = period.split("-")
    month = int(part[1:]) * 3 if part.startswith("Q") else int(part)
    return date(int(year), month, monthrange(int(year), month)[1])


def ratio(n, d):
    return 100 * n / d if n is not None and d is not None and d > 0 else None


def build(quotes, snapshots, analysis, today, updates=None, short=None):
    short = short or {}
    instruments = []
    source_info = {}
    for market, group in quotes["markets"].items():
        feeds = snapshots.get(market, {})
        for name, url in FEEDS[market].items():
            data = feeds.get(name, {})
            dated = data.get("rows", {})
            periods = sorted({row.get("period") or row.get("date") for row in dated.values()
                              if row.get("period") or row.get("date")})
            source_info[market + ":" + name] = {"url": data.get("source", url), "retrieved": data.get("retrieved"),
                "rows": len(dated), "periods": [periods[0], periods[-1]] if len(periods) > 1 else periods or None,
                "update": (updates or {}).get(market + ":" + name)}
        venue = short.get("markets", {}).get(market, {})
        if venue:
            source_info[market + ":sessions"] = {"url": venue["source"], "retrieved": venue["last"], "rows": venue["reports"]}
        source_info[market + ":history"] = {"url": "./data/market/analysis.json", "retrieved": analysis.get("publishedAt")}
        for code, quote in group["securities"].items():
            is_etf = code.startswith("00")
            cells = {}
            pieces = {key: value.get("rows", {}).get(code, {}) for key, value in feeds.items()}

            def cell(name, value, feed, raw=None, sources=None):
                if value is None:
                    return
                raw = raw if raw is not None else pieces.get(feed, {})
                stamp, fiscal = raw.get("date"), raw.get("period")
                effective = (period_end(fiscal) if feed in {"revenue", "income", "balance"} else date.fromisoformat(stamp)) if stamp else None
                # Fiscal period-end and report publication/extraction are distinct.
                stale = effective is None or not 0 <= (today - effective).days <= AGES[feed]
                expires = (effective + timedelta(days=AGES[feed])).isoformat() if effective else None
                cells[name] = [value, stamp, fiscal, sources or [market + ":" + feed], "stale" if stale else "valid", expires]

            def values(feed):
                return pieces.get(feed, {}).get("values", {})

            inc, bal = values("income"), values("balance")
            if not is_etf:
                for name in ("revenue", "growth"):
                    cell(name, values("revenue").get(name), "revenue")
                for name in ("pe", "pb", "yield"):
                    cell(name, values("valuation").get(name), "valuation")
                cell("eps", inc.get("eps"), "income")
                cell("margin", ratio(inc.get("gross"), inc.get("sales")), "income")
                cell("debt", ratio(bal.get("liabilities"), bal.get("assets")), "balance")
                fiscal = pieces.get("income", {}).get("period")
                if fiscal and fiscal == pieces.get("balance", {}).get("period"):
                    prior = feeds.get("balance", {}).get("yearEndEquity", {}).get(str(int(fiscal[:4]) - 1), {}).get(code)
                    equity = bal.get("equity")
                    if prior is not None and prior > 0 and equity is not None and equity > 0:
                        cell("roe", ratio(inc.get("net"), (equity + prior)/2), "income",
                             sources=[market + ":income", market + ":balance"])
                shares = values("profile").get("shares")
                profile = pieces.get("profile", {})
                trade = pieces.get("trading", {})
                price = values("trading").get("close")
                if shares and shares > 0 and price and price > 0 and profile.get("date") and trade.get("date"):
                    cell("cap", shares * price, "trading", {"date": min(profile["date"], trade["date"])},
                         [market + ":profile", market + ":trading"])
            turnover = values("trading").get("turnover")
            if turnover is not None and turnover >= 0:
                cell("turnover", turnover, "trading")
            hist = analysis.get("records", {}).get(market + ":" + code, {})
            bulk = short.get("records", {}).get(market + ":" + code, {})
            if venue.get("contiguous", 0) >= 21:
                history, origin, basis, relative = bulk, "sessions", short["basis"], "momentum"
            else:
                history, origin, basis, relative = hist, "history", "legacy-verified-splits", "relative"
            for field, source in (("momentum", relative), ("volatility", "volatility")):
                if history.get("asOf") and history.get(source) is not None:
                    cell(field, 100 * history[source], "history", {"date": history["asOf"]},
                         [market + ":" + origin])
                    cells[field].extend([basis, history.get("start")])
            classification = pieces.get("revenue", {}).get("industry") or pieces.get("profile", {}).get("industry")
            instruments.append({"code": code, "name": quote["name"], "market": market,
                                "kind": "etf" if is_etf else "stock", "industry": classification if not is_etf else None,
                                "quoteDay": group["tradeDate"], "watched": bool(hist), "metrics": cells})
    coverage = {}
    for kind in ("stock", "etf"):
        members = [r for r in instruments if r["kind"] == kind]
        coverage[kind] = {"total": len(members), "metrics": {
            m: {"fresh": sum(r["metrics"].get(m, [None] * 5)[4] == "valid" for r in members),
                "stale": sum(r["metrics"].get(m, [None] * 5)[4] == "stale" for r in members)}
            for m in METRICS}}
    return {"version": 1, "asOf": today.isoformat(), "coverage": coverage, "sources": source_info, "rollingSessions": short.get("markets", {}), "instruments": instruments}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    args = parser.parse_args()
    base = args.site / "data"
    sources = {m: {feed: read(ROOT / m / (feed + ".json"), {}) for feed in names}
               for m, names in FEEDS.items()}
    quotes = read(base / "tw-quotes.json")
    result = build(quotes, sources, read(base / "market/analysis.json", {}),
                   datetime.now(TAIPEI).date(), read(ROOT / "status.json", {}), make_stats(SESSION_ROOT, quotes))
    print("Rolling official sessions:", result["rollingSessions"], flush=True)
    replace(base / "screener.json", encode(result))
    import json
    print("Screener coverage:", json.dumps(result["coverage"]), flush=True)


if __name__ == "__main__":
    main()
