"""Fetch bounded, per-symbol official daily histories with a persistent month cache."""
import argparse
from datetime import date, datetime
import json
import math
from pathlib import Path
import re
import time
from urllib.error import HTTPError
from urllib.parse import urlencode

from scripts.update_quotes import TAIPEI, download

ROOT = Path("data/research")
UNIVERSE = {"0050": "TWSE", "2330": "TWSE", "6488": "TPEx", "00679B": "TPEx"}
HISTORY = {
    "TWSE": "https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY",
    "TPEx": "https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock",
}
SPLIT_SOURCE = "https://www.twse.com.tw/zh/ETFortune/announcement?company=A00005&date=20250617&fund=0050&seq=1&type=other"
SPLITS = {"0050": {"2025-06-18": 4}}
MIN_MONTH = date(2021, 11, 1)


def write_json(path, value):
    path.parent.mkdir(exist_ok=True, parents=True)
    temporary = path.with_suffix(".tmp")
    try:
        temporary.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n",
                             encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def fetch(url):
    for attempt in range(3):
        time.sleep(1.0 + 4 ** attempt * (attempt > 0))
        try:
            return download(url)
        except (OSError, ValueError) as error:
            if isinstance(error, HTTPError) and error.code not in {307, 429, 500, 502, 503, 504}:
                raise
            if attempt == 2:
                raise


def number(value):
    try:
        result = float(str(value).replace(",", "").strip())
    except ValueError:
        return None
    return result if math.isfinite(result) else None


def parse_month(payload, market, code, month, today):
    if market == "TWSE":
        if payload.get("date") != month.strftime("%Y%m%d") or not re.search(rf"\b{code}\b", payload.get("title", "")):
            raise ValueError("TWSE response month or code mismatch")
        rows, fields = payload["data"], payload["fields"]
    else:
        if str(payload.get("code")) != code or payload.get("date") != month.strftime("%Y%m%d"):
            raise ValueError("TPEx response month or code mismatch")
        table = payload["tables"][0]
        rows, fields = table["data"], table["fields"]
    expected = ["開盤", "最高", "最低", "收盤"]
    if [name.strip().removesuffix("價") for name in fields[3:7]] != expected:
        raise ValueError("Unexpected OHLC schema")
    volume_field = fields[1].strip()
    if volume_field not in {"成交股數", "成交仟股", "成交千股", "成交張數"}:
        raise ValueError("Unexpected volume unit")
    volume_scale = 1 if volume_field == "成交股數" else 1000
    result = {}
    for row in rows:
        year, m, d = map(int, row[0].split("/"))
        day = date(year + 1911, m, d)
        if day.month != month.month or day.year != month.year or day > today or day.isoformat() in result:
            raise ValueError("Invalid or duplicate trade date")
        opening, high, low, close = map(number, row[3:7])
        volume = number(row[1])
        if any(p is None for p in (opening, high, low, close)) or not volume:
            result[day.isoformat()] = [None] * 5
        else:
            if not 0 < low <= min(opening, close) <= max(opening, close) <= high or volume < 0 or not volume.is_integer():
                raise ValueError("Invalid OHLCV")
            result[day.isoformat()] = [opening, high, low, close, int(volume) * volume_scale]
    if not result:
        raise ValueError("Empty trading month")
    return result


def months(start, end):
    while start <= end:
        yield start
        start = date(start.year + (start.month == 12), start.month % 12 + 1, 1)


def update(code, market, start, today):
    path = ROOT / f"{code}.json"
    old = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    groups = dict(old.get("months", {}))
    if old and (old["code"] != code or old["market"] != market):
        raise ValueError("Cache identity mismatch")
    for month in months(start, today):
        key = month.strftime("%Y-%m")
        if key in groups and month < today.replace(day=1):
            # Refresh the immediately preceding month once after it has closed.
            group = groups[key]
            if group["complete"]:
                continue
        params = ({"date": month.strftime("%Y%m%d"), "stockNo": code} if market == "TWSE"
                  else {"date": month.strftime("%Y/%m/%d"), "code": code})
        url = HISTORY[market] + "?" + urlencode({**params, "response": "json"})
        try:
            rows = parse_month(fetch(url), market, code, month, today)
        except (ValueError, OSError, KeyError, IndexError) as error:
            print(f"{code} {key}: unavailable ({error})", flush=True)
            continue
        previous = groups.get(key, {}).get("rows", {})
        if previous.keys() - rows.keys():
            print(f"{code} {key}: refusing truncated month", flush=True)
            continue
        groups[key] = {"complete": month < today.replace(day=1), "rows": rows}
    if not groups:
        raise RuntimeError(f"{code}: no validated months")
    if groups != old.get("months"):
        write_json(path, {"version": 1, "market": market, "code": code, "source": HISTORY[market],
                          "updatedAt": datetime.now(TAIPEI).isoformat(timespec="seconds"),
                          "splits": SPLITS.get(code, {}), "splitSource": SPLIT_SOURCE if code in SPLITS else None,
                          "months": dict(sorted(groups.items()))})
    print(code, len(groups), "months", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--code", choices=UNIVERSE)
    parser.add_argument("--start", type=date.fromisoformat, default=MIN_MONTH)
    args = parser.parse_args()
    if args.start.day != 1:
        parser.error("--start must be the first day of a month")
    today = datetime.now(TAIPEI).date()
    for code, market in UNIVERSE.items():
        if args.code is None or code == args.code:
            update(code, market, args.start, today)


if __name__ == "__main__":
    main()
