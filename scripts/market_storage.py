"""Shared archive I/O, watchlist validation and date policy."""
from datetime import date
import gzip
import json
import re

from scripts.research_history import HISTORY

CODE = re.compile(r"(?:[1-9][0-9]{3}[A-Z]?|00[0-9]{2,4}[A-Z]?)")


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


