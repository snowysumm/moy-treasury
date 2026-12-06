"""Verify public-only aggregation and preservation of the last successful update."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from scripts.market_storage import read
from scripts.screener_sessions import parse, twd_eligible
from scripts.workstation_publish import previous, record, summarize, turnover_from_screen
from datetime import date


class WorkstationTests(TestCase):
    def test_coverage_prior_and_industry(self):
        stocks = {"0050": {"kind": "etf"}, "2330": {"kind": "stock", "industry": "IC"},
                  "7777": {"kind": "stock", "industry": "IC"}, "8888": {"kind": "stock", "industry": "IC"}}
        today = {"0050": 50, "2330": 105, "7777": 40, "8888": 1}
        yesterday = {"0050": 50, "2330": 100, "8888": 100}
        counts, groups, base = summarize(today, yesterday, stocks, set())
        self.assertEqual(counts, {"up": 1, "flat": 1, "down": 0})
        self.assertEqual(groups[0]["count"], 1)
        self.assertEqual(base, 0)
        self.assertEqual(previous("2026-02-23", {"2026": ["02-20"]}), "2026-02-19")
        self.assertIsNone(previous("2026-01-01", {"2026": ["01-01"]}))

    def test_turnover_only_uses_same_day_and_valid_cells(self):
        day = "2026-12-04"
        catalog = {"0050": {"metrics": {"turnover": [55, day, None, [], "valid"]}}}
        self.assertEqual(turnover_from_screen(catalog, day)["value"], 55)
        self.assertIsNone(turnover_from_screen(catalog, "2026-12-03"))
        payload = {"date": "20261204", "tables": [
            {"fields": ["證券代號", "收盤價", "成交金額"], "data": [["0050", "50", "900"], ["2330", "700", "1,000"], ["00628K", "20", "1,000,000"]]}
        ]}
        amount = {}
        self.assertEqual(len(parse(payload, "TWSE", date.fromisoformat(day), floor=1, turnover=amount)), 3)
        self.assertEqual(amount["value"], 1900)
        self.assertEqual(amount["basis"], "report")
        self.assertEqual(amount["total"], 2)
        self.assertFalse(twd_eligible("00628K"))
        self.assertTrue(twd_eligible("00679B"))

    def test_failed_workflow_keeps_last_success(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "status.json"
            record(["quote=success"], path)
            stamp = read(path)["quote"]["lastSuccess"]
            record(["quote=failure", "history=skipped"], path)
            self.assertEqual(read(path)["quote"]["lastSuccess"], stamp)
            self.assertEqual(read(path)["quote"]["state"], "failure")
            self.assertNotIn("history", read(path))


class ShellGuardTests(TestCase):
    def test_storage_recovery_is_inlined_before_every_other_script(self):
        from scripts.portfolio_publish import install_shell
        shell = ('<!doctype html><html><head><meta charset="utf-8"><style>a{}</style></head>'
                 '<body><script>app()</script><script src="./quotes.js"></script></body></html>')
        with TemporaryDirectory() as tmp:
            index = Path(tmp) / "index.html"
            index.write_text(shell, encoding="utf-8")
            install_shell(Path(tmp))
            html = index.read_text(encoding="utf-8")
        guard = Path("storage-safety.js").read_text(encoding="utf-8")
        first = html.index("<script")
        self.assertEqual(html[first:first + len("<script>") + len(guard)], "<script>" + guard)
        self.assertLess(first, html.index("</head>"))
        self.assertEqual(html.count("MoyStorageSafety ="), 1)

    def test_shell_with_a_script_in_head_is_refused(self):
        from scripts.portfolio_publish import install_shell
        with TemporaryDirectory() as tmp:
            index = Path(tmp) / "index.html"
            index.write_text('<html><head><script>x()</script></head><body></body></html>', encoding="utf-8")
            with self.assertRaises(ValueError):
                install_shell(Path(tmp))
