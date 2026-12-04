from datetime import datetime
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts.update_quotes import MARKETS, TAIPEI, update


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.output = Path(directory.name) / "data" / "tw-quotes.json"
        self.now = datetime(2026, 12, 5, 9, tzinfo=TAIPEI)
        self.feeds = {}
        for market, (url, code, name, price, minimum) in MARKETS.items():
            rows = [{code: str(number), name: "測試證券", price: "10.5", "Date": "1151204"}
                    for number in range(1000 if market == "TWSE" else 3000,
                                        (1000 if market == "TWSE" else 3000) + minimum)]
            rows += [{code: "0050" if market == "TWSE" else "00679B", name: "測試 ETF",
                      price: " ---" if market == "TWSE" else "1,234.50", "Date": "1151204"}]
            self.feeds[url] = rows

    def refresh(self):
        update(self.output, self.feeds.__getitem__, self.now)

    def test_etf_codes_prices_and_unchanged_run(self):
        self.refresh()
        original = self.output.read_bytes()
        data = json.loads(original)
        self.assertIsNone(data["markets"]["TWSE"]["securities"]["0050"]["close"])
        self.assertEqual(data["markets"]["TPEx"]["securities"]["00679B"]["close"], 1234.5)
        self.assertEqual(data["markets"]["TWSE"]["tradeDate"], "2026-12-04")
        self.now = self.now.replace(hour=12)
        self.refresh()
        self.assertEqual(original, self.output.read_bytes())

    def test_mixed_market_dates_are_preserved(self):
        for row in self.feeds[MARKETS["TWSE"][0]]:
            row["Date"] = "1151203"
        self.refresh()
        markets = json.loads(self.output.read_bytes())["markets"]
        self.assertEqual(markets["TWSE"]["tradeDate"], "2026-12-03")
        self.assertEqual(markets["TPEx"]["tradeDate"], "2026-12-04")

    def test_invalid_payloads_preserve_previous_snapshot(self):
        self.refresh()
        original = self.output.read_bytes()
        url = MARKETS["TPEx"][0]
        rows = self.feeds[url]
        broken = [
            rows[:30], rows + [rows[-1]],
            [dict(row, Date="1151203") for row in rows],
            [dict(row, Date="1151207") for row in rows],
            [dict(row, Date="1151205") for row in rows],
            [dict(rows[0], Date="1151203"), *rows[1:]],
            [dict(rows[0], Close="pending"), *rows[1:]],
        ]
        for candidate in broken:
            with self.subTest(size=len(candidate), first=candidate[0]):
                self.feeds[url] = candidate
                with self.assertRaises(ValueError):
                    self.refresh()
                self.assertEqual(original, self.output.read_bytes())

    def test_network_failure_preserves_previous_snapshot(self):
        self.refresh()
        original = self.output.read_bytes()

        def offline(_url):
            raise TimeoutError("test connection timeout")

        with self.assertRaises(TimeoutError):
            update(self.output, offline, self.now)
        self.assertEqual(original, self.output.read_bytes())
