from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts.market_storage import encode, read, replace
from scripts.screener_collect import normalize, collect
from scripts.screener_publish import build


class ScreenerTests(unittest.TestCase):
    def test_invalid_rows(self):
        valid = {"Code": "0050", "Date": "1151204", "ClosingPrice": "90", "TradeValue": "1,000"}
        got = normalize([valid], "trading", "2026-12-06", {"0050"}, 1)
        self.assertEqual(got["0050"]["values"]["turnover"], 1000)
        for rows in ([valid, valid], [{**valid, "Date": "1151207"}], [dict(valid, Date="garbage")]):
            with self.assertRaises(ValueError):
                normalize(rows, "trading", "2026-12-06", {"0050"}, 1)

    def test_failure_preserves_feed(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            file = root / "TWSE/revenue.json"
            original = {"source": "official", "rows": {"2330": {}}}
            replace(file, encode(original))

            def refresh(_):
                raise TimeoutError()

            markets = {m: {"securities": {}} for m in ("TWSE", "TPEx")}
            collect(root, {"markets": markets}, "2026-12-06", refresh)
            self.assertEqual(read(file), original)

    def test_fiscal_values_missing_data_and_etf_separation(self):
        def source(kind, fiscal, metrics):
            return {"rows": {"2330": {"date": "2026-12-05", "period": fiscal, "values": metrics},
                             "0050": {"date": "2026-12-05", "period": fiscal, "values": metrics}}}

        quotes = {"markets": {"TWSE": {"tradeDate": "2026-12-04",
                  "securities": {"2330": {"name": "測試公司"}, "0050": {"name": "測試基金"}}}}}
        snapshots = {"TWSE": {"income": source("income", "2026-Q3", {"eps": 4, "sales": 200, "gross": 100, "net": 30}),
                              "balance": source("balance", "2026-Q3", {"assets": 200, "liabilities": 50, "equity": 200}),
                              "revenue": source("revenue", "2026-01", {"growth": 3})}}
        snapshots["TWSE"]["balance"]["yearEndEquity"] = {"2025": {"2330": 100}}
        result = build(quotes, snapshots, {}, date(2026, 12, 6))
        stock, etf = result["instruments"]
        self.assertEqual(stock["metrics"]["roe"][0], 20)
        self.assertEqual(stock["metrics"]["margin"][0], 50)
        self.assertEqual(stock["metrics"]["debt"][0], 25)
        self.assertEqual(stock["metrics"]["growth"][4], "stale")
        self.assertEqual(etf["metrics"], {})
        snapshots["TWSE"]["balance"]["yearEndEquity"] = {}
        self.assertNotIn("roe", build(quotes, snapshots, {}, date(2026, 12, 6))["instruments"][0]["metrics"])
