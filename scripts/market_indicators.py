"""Derive an as-of technical snapshot from staged research histories, without training."""
import argparse
from datetime import date
from math import log, sqrt
from pathlib import Path
from statistics import fmean, pstdev

from scripts.market_storage import encode, read, replace

WINDOWS = (5, 10, 20, 60, 120, 240)
NOT_IMPLEMENTED = ["全研究名單的每日財報與籌碼快照", "自訂監測警報", "模型新預測"]


def recent(rows):
    """Use only a priced trailing segment. Do not bridge missing price rows or long gaps."""
    trailing = []
    for row in rows:
        day = date.fromisoformat(row[0])
        if row[4] is None:
            trailing.clear()
            continue
        if trailing and (day - date.fromisoformat(trailing[-1][0])).days > 16:
            trailing.clear()
        trailing.append(row)
    return trailing[-300:]


def smooth(values, size, weight):
    if len(values) < size:
        return []
    result = [fmean(values[:size])]
    for value in values[size:]:
        result.append(result[-1] + weight * (value - result[-1]))
    return result


def indicators(rows, benchmark):
    rows = recent(rows)
    closes = [r[4] for r in rows]
    volumes = [r[5] for r in rows[-21:]]
    means = {size: fmean(closes[-size:]) if len(closes) >= size else None for size in WINDOWS}
    ma20, ma60 = means[20], means[60]
    delta = [right - left for left, right in zip(closes, closes[1:])]
    up = smooth([max(x, 0) for x in delta], 14, 1 / 14)
    down = smooth([max(-x, 0) for x in delta], 14, 1 / 14)
    rsi = None
    if up and down:
        rsi = 100 * up[-1] / (up[-1] + down[-1]) if up[-1] + down[-1] else 50
    slow = smooth(closes, 26, 2 / 27)
    fast = smooth(closes, 12, 2 / 13)
    macd = [a - b for a, b in zip(fast[14:], slow)]
    signal = smooth(macd, 9, 2 / 10)
    spread = 2 * pstdev(closes[-20:]) if ma20 is not None else None
    true_ranges = []
    for previous, row in zip(rows, rows[1:]):
        high, low = row[2], row[3]
        if high is None or low is None:
            true_ranges.clear()
        else:
            true_ranges.append(max(high - low, abs(high - previous[4]), abs(low - previous[4])))
    atr = smooth(true_ranges, 14, 1 / 14)
    relative = None
    common = [r for r in rows if r[0] in benchmark][-21:]
    if len(common) == 21 and common[-1][0] == rows[-1][0]:
        first, last = common[0], common[-1]
        relative = last[4] / first[4] - benchmark[last[0]] / benchmark[first[0]]
    return {
        "asOf": rows[-1][0] if rows else None,
        "observations": len(rows),
        "ma": means,
        "rsi": rsi,
        "macd": macd[-1] if macd else None,
        "signal": signal[-1] if signal else None,
        "band": [ma20 - spread, ma20 + spread] if spread is not None else None,
        "atr": atr[-1] if atr else None,
        "volumeChange": volumes[-1] / fmean(volumes[:-1]) - 1
            if len(volumes) == 21 and None not in volumes and sum(volumes[:-1]) else None,
        "volatility": pstdev([log(b / a) for a, b in zip(closes[-21:-1], closes[-20:])]) * sqrt(252)
            if len(closes) >= 21 else None,
        "trend": ("短期偏強" if ma20 >= ma60 else "短期偏弱") if ma20 is not None and ma60 is not None else None,
        "relative": relative,
    }


def scoped_rows(root, record, events):
    own_events = [event for event in events if event["market"] == record["market"]
                  and event["code"] == record["code"] and event["kind"] in {"split", "reverseSplit"}]
    rows = []
    for year in record["years"][-3:]:
        series = read(root / record["market"] / record["code"] / (year + ".json.gz"))
        for day, o, h, low, close, volume in series:
            factor = 1
            for event in own_events:
                if day < event["effectiveDate"]:
                    factor *= event["shareRatio"]
            rows.append([day, *[p / factor if p is not None else None for p in (o, h, low, close)], volume])
    return rows


def build(root):
    index = read(root / "index.json")
    events = read(root / "actions.json")["events"]
    records = index["records"]
    reference = records.get("TWSE:0050")
    reference_rows = recent(scoped_rows(root, reference, events)) if reference else []
    benchmark = {row[0]: row[4] for row in reference_rows}
    values = {}
    for key, item in records.items():
        if not item["watched"]:
            continue
        metrics = indicators(scoped_rows(root, item, events), benchmark)
        fields = {"MA" + str(window): value for window, value in metrics["ma"].items()}
        fields.update({name: metrics[name] for name in ("rsi", "macd", "signal", "band", "atr",
                                                       "volumeChange", "volatility", "trend", "relative")})
        quote_day = item.get("quoteDay")
        as_of = metrics["asOf"]
        state = ("insufficient" if not as_of else "unknownOfficialDate" if not quote_day
                 else "awaitingPrices" if as_of < quote_day else "current")
        values[key] = {"name": item["name"], "market": item["market"], "complete": item["complete"], **metrics,
                       "monitor": {"state": state, "officialDay": quote_day,
                                   "available": [name for name, value in fields.items() if value is not None],
                                   "insufficient": [name for name, value in fields.items() if value is None]}}
    replace(root / "analysis.json", encode({"version": 1, "basis": "price-known-splits", "benchmark": "0050",
                                          "publishedAt": index["updatedAt"], "notImplemented": NOT_IMPLEMENTED, "records": values}))
    print(f"Technical analysis: {len(values)} research instruments")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    build(parser.parse_args().root)
