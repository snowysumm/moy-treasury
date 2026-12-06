from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts.market_storage import encode, read, replace
from scripts.screener_collect import normalize, collect, validate_refresh, FEEDS, ROOT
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
            self.assertEqual(read(root / 'status.json')['TWSE:revenue']['state'], 'retained')
            self.assertEqual(read(root / 'status.json')['TPEx:revenue']['state'], 'unavailable')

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

    def test_column_loss_fails_even_when_all_issuers_are_present(self):
        def raw(c, growth):
            return {"公司代號": c, "出表日期": "1151205", "資料年月": "11510",
                    "營業收入-當月營收": "12", "營業收入-去年同月增減(%)": growth}
        active = {f"{n:04d}" for n in range(1000, 1120)}
        rows = [raw(c, "0") for c in sorted(active)]
        old = normalize(rows, "revenue", "2026-12-06", active)
        for item in rows[:18]:
            item.pop("營業收入-去年同月增減(%)")
        current = normalize(rows, "revenue", "2026-12-06", active)
        with self.assertRaisesRegex(ValueError, 'growth.*regressed'):
            validate_refresh('revenue', current, old, active)
        with TemporaryDirectory() as folder:
            root = Path(folder)
            file = root / "TWSE/revenue.json"
            replace(file, encode({"source": "official", "rows": old}))
            original = file.read_bytes()
            markets = {m: {"securities": active} for m in ("TWSE", "TPEx")}
            collect(root, {"markets": markets}, "2026-12-06", lambda _: rows)
            self.assertEqual(file.read_bytes(), original)
            result = read(root / "status.json")["TWSE:revenue"]
            self.assertEqual(result["state"], "retained")
            self.assertIn("growth", result["reason"])

    def test_period_and_date_regression_are_independent_of_row_count(self):
        base = {"1101": {"date": "2026-12-05", "period": "2026-Q3",
                         "values": {"eps": 0, "sales": 100, "gross": 1, "net": -5}}}
        validate_refresh("income", base, base, {"1101"})
        for key, value in [("period", "2026-Q2"), ("date", "2026-12-04")]:
            older = {"1101": {**base["1101"], key: value}}
            with self.assertRaisesRegex(ValueError, f"{key} moved backwards"):
                validate_refresh("income", older, base, {"1101"})

    def test_future_fiscal_period_rejected_before_snapshot(self):
        row = {"公司代號": "1101", "出表日期": "1151205", "年度": "115", "季別": "4",
               "基本每股盈餘（元）": "2"}
        with self.assertRaisesRegex(ValueError, "future source period"):
            normalize([row], "income", "2026-12-06", {"1101"}, 1)

    def test_source_retention_status_in_public_payload(self):
        report = build({"markets": {"TWSE": {"tradeDate": "2026-12-04", "securities": {}}}},
                       {}, {}, date(2026, 12, 6), {"TWSE:revenue": {"state": "retained", "attemptedAt": "2026-12-06"}})
        self.assertEqual(report["sources"]["TWSE:revenue"]["update"]["state"], "retained")

    def test_existing_official_snapshots_meet_update_floors(self):
        quotes = read(Path("data/tw-quotes.json"))
        for market, feeds in FEEDS.items():
            active = quotes["markets"][market]["securities"]
            for feed in feeds:
                with self.subTest(market=market, feed=feed):
                    rows = read(ROOT / market / (feed + ".json"))["rows"]
                    validate_refresh(feed, rows, rows, active)
