from datetime import date, timedelta
import gzip
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import parse_qs, urlsplit

from scripts.market_storage import encode, replace
from scripts.screener_sessions import archive_market, make_stats, parse


def payload(day, rows):
    return {"date": day.replace("-", ""), "tables": [
        {"fields": ["證券代號", "收盤價"], "data": rows}
    ]}


class SessionsTests(unittest.TestCase):
    def test_validation(self):
        day = date(2026, 12, 4)
        self.assertEqual(parse(payload(day.isoformat(), [["0050", "60"], ["00679B", "20"]]), "TWSE", day, 2),
                         {"0050": 60, "00679B": 20})
        for invalid in [payload("2026-12-03", [["0050", "60"]]),
                        payload(day.isoformat(), [["0050", "60"], ["0050", "62"]]),
                        payload(day.isoformat(), [["0050", "--"]])]:
            with self.assertRaises(ValueError):
                parse(invalid, "TWSE", day, 1)
        self.assertIsNone(parse({"date": "20261204", "stat": "查無資料"}, "TWSE", day, 1))
        with self.assertRaises(ValueError):
            parse({"stat": "OK"}, "TPEx", day, 1)

    def test_batched_resume_and_failed_snapshot_is_not_overwritten(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            calls = []
            day = date(2026, 12, 4)
            rows = [[str(n), "20"] for n in range(1000, 1900)]

            def fetch(url):
                stamp = parse_qs(urlsplit(url).query)["date"][0]
                calls.append(stamp)
                return {"date": stamp, "tables": [{"fields": ["證券代號", "收盤價"], "data": rows}]}

            self.assertEqual(archive_market(root, "TWSE", day, 1, fetch), 1)
            first = root / "TWSE/2026-12-04.json.gz"
            stored = first.read_bytes()
            self.assertEqual(archive_market(root, "TWSE", day, 1, fetch), 2)
            self.assertEqual(calls, ["20261204", "20261203"])
            archive_market(root, "TWSE", day, 1, lambda _url: {"stat": "OK"})
            self.assertEqual(first.read_bytes(), stored)

    def test_returns_require_same_dates_and_no_missing_or_discontinuous_prices(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            start = date(2026, 11, 1)
            dates = [(start + timedelta(days=i)).isoformat() for i in range(32)
                     if (start + timedelta(days=i)).weekday() < 5][-21:]
            for i, name in enumerate(dates):
                values = {"0050": 50 + i, "2330": 100 + 2 * i, "1111": 100 if i < 10 else 50, "2222": 20}
                if i == 4:
                    del values["2222"]
                replace(root / "TWSE" / (name + ".json.gz"), gzip.compress(encode(values)))
            quote = {"markets": {"TWSE": {"tradeDate": dates[-1], "securities": {"2330": {}, "1111": {}, "2222": {}}}}}
            result = make_stats(root, quote)
            self.assertEqual(result["markets"]["TWSE"]["contiguous"], 21)
            self.assertAlmostEqual(result["records"]["TWSE:2330"]["momentum"], 0)
            self.assertGreater(result["records"]["TWSE:2330"]["volatility"], 0)
            self.assertNotIn("TWSE:1111", result["records"])
            self.assertNotIn("TWSE:2222", result["records"])
            (root / "TWSE" / (dates[-3] + ".json.gz")).unlink()
            self.assertFalse(make_stats(root, quote)["records"])
