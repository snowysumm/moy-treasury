from datetime import date, datetime, timedelta
import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from scripts.market_history import encode, prepare, update, replace, selection, read
from scripts.update_quotes import TAIPEI


class MarketHistoryTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.archive = self.root / "archive"
        self.dest = self.root / "site"
        self.end = date(2026, 12, 4)
        self.now = datetime(2026, 12, 5, 19, tzinfo=TAIPEI)
        self.config({"market": "TWSE", "code": "0050", "listedOn": "2026-11-01"},
                    {"market": "TPEx", "code": "00679B", "listedOn": "2026-12-01"})
        replace(self.root / "data/tw-quotes.json", encode({"markets": {
            "TWSE": {"tradeDate": "2026-12-04", "securities": {"0050": {"name": "測試 ETF", "close": 66},
                                                               "2330": {"name": "僅快照", "close": 23}}},
            "TPEx": {"tradeDate": "2026-12-04", "securities": {"00679B": {"name": "測試 ETF", "close": 20}}}
        }}))
        self.calls = []

    def config(self, *instruments):
        replace(self.root / "data/research-watchlist.json", encode({"version": 1, "instruments": instruments}))

    def official(self, url):
        params = parse_qs(urlsplit(url).query)
        raw_date = params["date"][0].replace("/", "")
        year, month = int(raw_date[:4]) - 1911, raw_date[4:6]
        code = (params.get("code") or params["stockNo"])[0]
        self.calls.append((code, month))
        row = [f"{year}/{month}/04", "2", "", "10", "11", "9", "10"]
        if code == "0050":
            return {"date": raw_date, "title": "0050 測試", "fields": ["日期", "成交股數", "", "開盤價", "最高價", "最低價", "收盤價"],
                    "data": [row]}
        return {"code": code, "date": raw_date, "tables": [{"fields": ["日期", "成交張數", "", "開盤", "最高", "最低", "收盤"], "data": [row]}]}

    def run_batch(self, budget=1, fetch=None, end=None, now=None):
        update(self.archive, self.root, end or self.end, budget, fetch or self.official, now or self.now)

    def test_ration_resume_partition_and_identifiers(self):
        self.run_batch()
        self.assertCountEqual(self.calls, [("0050", "12"), ("00679B", "12")])
        before = prepare(self.archive, self.dest, self.root, self.end)
        self.assertEqual(before["coverage"]["research"]["complete"], 1)
        self.run_batch()
        self.assertEqual(self.calls[-1], ("0050", "11"))
        after = prepare(self.archive, self.dest, self.root, self.end)
        self.assertEqual(after["coverage"]["research"]["complete"], 2)
        self.assertEqual(after["coverage"]["all"]["total"], 3)
        self.assertNotIn("TWSE:2330", after["records"])
        self.assertEqual(after["records"]["TPEx:00679B"]["rows"], 1)
        self.assertEqual(read(self.dest / "TPEx/00679B/2026.json.gz")[0][5], 2000)
        self.assertEqual(len(self.calls), 3)

    def test_failure_preserves_last_valid_and_updates_other_source(self):
        self.run_batch()
        p = self.archive / "TWSE/0050/2026-12.json.gz"
        before = p.read_bytes()

        def offline(url):
            if "twse.com" in url:
                raise TimeoutError("fixture timeout")
            return self.official(url)

        self.run_batch(2, offline, self.end + timedelta(days=1), self.now + timedelta(days=1))
        self.assertEqual(p.read_bytes(), before)
        after = prepare(self.archive, self.dest, self.root, self.end)
        self.assertTrue(after["markets"]["TWSE"]["failures"])
        self.assertFalse(after["markets"]["TPEx"]["failures"])

    def test_rate_limit_cools_down_one_exchange_across_batches(self):
        calls = []

        def restrict(url):
            calls.append(url)
            if "twse.com" in url:
                raise HTTPError(url, 429, "rate limited", None, None)
            return self.official(url)

        self.run_batch(2, restrict)
        self.run_batch(2, restrict, now=self.now + timedelta(hours=1))
        self.assertEqual(sum("twse.com" in url for url in calls), 1)
        self.assertEqual(sum("tpex.org" in url for url in calls), 1)

    def test_missing_fields_cannot_replace_priced_session(self):
        self.run_batch()
        p = self.archive / "TWSE/0050/2026-12.json.gz"
        before = p.read_bytes()

        def blank_close(url):
            response = self.official(url)
            if "twse.com" in url:
                response["data"][0][6] = "--"
            return response

        self.run_batch(1, blank_close, self.end + timedelta(days=1), self.now + timedelta(days=1))
        self.assertEqual(p.read_bytes(), before)

    def test_truncation_and_duplicate_config(self):
        self.run_batch()
        p = self.archive / "TWSE/0050/2026-12.json.gz"
        f = json.loads(gzip.decompress(p.read_bytes()))
        f["rows"]["2026-12-03"] = f["rows"]["2026-12-04"]
        original = gzip.compress(encode(f))
        replace(p, original)
        self.run_batch(1, end=self.end + timedelta(days=1), now=self.now + timedelta(days=1))
        self.assertEqual(p.read_bytes(), original)
        rule = {"market": "TWSE", "code": "0050"}
        self.config(rule, rule)
        with self.assertRaises(ValueError):
            selection(self.root)
