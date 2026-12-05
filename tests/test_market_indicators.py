from datetime import date, timedelta
import unittest

from scripts.market_indicators import indicators


class MarketIndicatorsTests(unittest.TestCase):
    def test_increasing_prices_and_matched_benchmark(self):
        start = date(2026, 1, 1)
        rows = [[(start + timedelta(days=i)).isoformat(), 100 + i, 101 + i, 99 + i, 100 + i, 100]
                for i in range(30)]
        report = indicators(rows, {row[0]: row[4] for row in rows})
        self.assertEqual(report["asOf"], rows[-1][0])
        self.assertEqual(report["ma"][5], 127)
        self.assertIsNone(report["ma"][60])
        self.assertEqual(report["rsi"], 100)
        self.assertEqual(report["atr"], 2)
        self.assertEqual(report["volumeChange"], 0)
        self.assertAlmostEqual(report["relative"], 0)
        self.assertAlmostEqual(report["macd"], 7)

    def test_gap_and_missing_rows_do_not_create_values(self):
        rows = [["2026-01-02", 50, 55, 45, 51, 100],
                ["2026-02-02", 51, 53, 50, 52, 99],
                ["2026-02-03", None, None, None, None, None]]
        report = indicators(rows[:-1], {})
        self.assertEqual(report["observations"], 1)
        self.assertIsNone(report["ma"][5])
        self.assertIsNone(report["relative"])
        self.assertIsNone(indicators(rows, {})["asOf"])

    def test_benchmark_requires_current_close(self):
        start = date(2026, 1, 1)
        rows = [[(start + timedelta(days=i)).isoformat(), 20, 20, 20, 20, 100] for i in range(23)]
        self.assertIsNone(indicators(rows, {row[0]: row[4] for row in rows[:-1]})["relative"])
        self.assertEqual(indicators(rows, {})["rsi"], 50)
