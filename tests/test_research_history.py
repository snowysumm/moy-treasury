from datetime import date
import unittest

from scripts.research_history import months, parse_month


class HistoryTests(unittest.TestCase):
    def test_tpex_current_volume_and_suspended_row(self):
        month = date(2026, 12, 1)
        table = {"fields": ["日期", "成交張數", "成交仟元", "開盤", "最高", "最低", "收盤"],
                 "data": [["115/12/01", "8,977", "", "610", "618", "606", "618"],
                          ["115/12/02", "0", "", "--", "--", "--", "--"]]}
        payload = {"code": "6488", "date": "20261201", "tables": [table]}
        rows = parse_month(payload, "TPEx", "6488", month, month.replace(day=4))
        self.assertEqual(rows["2026-12-01"], [610, 618, 606, 618, 8977000])
        self.assertEqual(rows["2026-12-02"], [None] * 5)
        with self.assertRaises(ValueError):
            parse_month(payload, "TPEx", "2330", month, month.replace(day=4))
        table["data"].append(table["data"][0])
        with self.assertRaises(ValueError):
            parse_month(payload, "TPEx", "6488", month, month.replace(day=4))

    def test_twse_zero_prefix_and_high_low_integrity(self):
        month = date(2026, 12, 1)
        payload = {"date": "20261201", "title": "115年12月 0050 元大台灣50",
                   "fields": ["日期", "成交股數", "成交金額", "開盤價", "最高價", "最低價", "收盤價"],
                   "data": [["115/12/01", "1234", "", "60", "62", "59", "61"]]}
        self.assertEqual(parse_month(payload, "TWSE", "0050", month, month)["2026-12-01"][4], 1234)
        payload["data"][0][4] = "57"
        with self.assertRaises(ValueError):
            parse_month(payload, "TWSE", "0050", month, month)

    def test_month_list_crosses_year(self):
        self.assertEqual(list(months(date(2025, 12, 1), date(2026, 1, 1))),
                         [date(2025, 12, 1), date(2026, 1, 1)])
