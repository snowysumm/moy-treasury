"""Build the public TWSE/TPEx closing-price snapshot."""

import argparse
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.request import Request, urlopen


TAIPEI = timezone(timedelta(hours=8))
MARKETS = {
    "TWSE": ("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL",
             "Code", "Name", "ClosingPrice", 900),
    "TPEx": ("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes",
             "SecuritiesCompanyCode", "CompanyName", "Close", 700),
}
CODE = re.compile(r"(?:[1-9][0-9]{3}[A-Z]?|00[0-9]{2,4}[A-Z]?)")
PRICE = re.compile(r"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?")


def market_snapshot(market, rows, today, previous):
    url, code_key, name_key, price_key, minimum = MARKETS[market]
    if not isinstance(rows, list) or not rows:
        raise ValueError(f"{market}: missing rows")
    dates, securities = set(), {}
    for row in rows:
        raw_date = row["Date"].strip()
        if not re.fullmatch(r"[0-9]{7}", raw_date):
            raise ValueError(f"{market}: invalid ROC date")
        day = date(int(raw_date[:3]) + 1911, int(raw_date[3:5]), int(raw_date[5:]))
        dates.add(day)
        code = row[code_key].strip()
        if not CODE.fullmatch(code):
            continue
        name = row[name_key].strip()
        raw = row[price_key].strip()
        if not name or code in securities:
            raise ValueError(f"{market}: missing name or duplicate symbol {code}")
        if raw in ("", "--", "---", "----"):
            close = None
        else:
            if not PRICE.fullmatch(raw):
                raise ValueError(f"{market}: malformed closing price for {code}")
            close = float(raw.replace(",", ""))
            if not 0 < close < float("inf"):
                raise ValueError(f"{market}: invalid closing price for {code}")
        securities[code] = {"name": name, "close": close}
    if len(dates) != 1:
        raise ValueError(f"{market}: mixed trading dates")
    day = dates.pop()
    iso = day.isoformat()
    if day > today or day.weekday() >= 5 or (today - day).days > 14:
        raise ValueError(f"{market}: unexpected trading date {iso}")
    old = (previous or {}).get("securities", {})
    if previous and iso < previous["tradeDate"]:
        raise ValueError(f"{market}: trading date regressed")
    priced = sum(row["close"] is not None for row in securities.values())
    if (len(securities) < max(minimum, len(old) * .9)
            or priced < len(securities) * .9):
        raise ValueError(f"{market}: incomplete snapshot ({priced}/{len(securities)})")
    if previous and iso == previous["tradeDate"] and securities == old:
        return previous
    return {"source": url, "tradeDate": iso, "securities": securities}


def download(url):
    request = Request(url, headers={"Accept": "application/json", "User-Agent": "Moys-Treasury/0.3"})
    with urlopen(request, timeout=30) as response:
        content = response.read(20_000_001)
    if len(content) > 20_000_000:
        raise ValueError("official response exceeds size limit")
    return json.loads(content)


def update(output, get_rows=download, now=None):
    now = now or datetime.now(TAIPEI)
    previous = json.loads(output.read_text(encoding="utf-8")) if output.exists() else {}
    old_markets = previous.get("markets", {})
    markets = {
        market: market_snapshot(market, get_rows(spec[0]), now.date(), old_markets.get(market))
        for market, spec in MARKETS.items()
    }
    duplicate_codes = markets["TWSE"]["securities"].keys() & markets["TPEx"]["securities"].keys()
    # A transfer may appear on both feeds when their trading dates differ.
    if duplicate_codes and markets["TWSE"]["tradeDate"] == markets["TPEx"]["tradeDate"]:
        raise ValueError("duplicate codes across markets for the same trading date")
    for market, value in markets.items():
        if value is not old_markets.get(market):
            value["updatedAt"] = now.isoformat(timespec="seconds")
        print(f"{market}: {value['tradeDate']}, {len(value['securities'])} securities")
    if markets == old_markets:
        return
    data = {"version": 1, "markets": markets}
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n",
                                     dir=output.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            json.dump(data, file, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
            file.write("\n")
            file.close()
            os.replace(temporary, output)
        finally:
            temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("data/tw-quotes.json"))
    update(parser.parse_args().output)
