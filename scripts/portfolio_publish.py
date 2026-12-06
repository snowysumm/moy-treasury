"""Package public rolling closes for the local-only portfolio tools."""
import argparse
import gzip
import math
from pathlib import Path

from scripts.market_storage import encode, read, replace
from scripts.screener_sessions import ROOT, dates_at


def install_shell(site):
    """Add the independent lab to the staged app shell."""
    index = site / "index.html"
    html = index.read_text(encoding="utf-8")
    style = ''.join(f'<link rel="stylesheet" href="./{name}.css">' for name in ("portfolio-lab", "workstation"))
    scripts = "".join(f'<script src="./{name}.js"></script>'
                      for name in ("portfolio-engine", "portfolio-paper", "portfolio-lab", "workstation-core", "workstation"))
    for marker in ("</head>", "</body>"):
        if html.count(marker) != 1:
            raise ValueError("Unexpected app shell structure")
    html = html.replace("</head>", style + "</head>").replace("</body>", scripts + "</body>")
    index.write_text(html.replace("Private investment & research office · V0.8", "Private investment & research office · V1.0")
                     .replace("V0.8 Research Engine", "V1.0 每日投資研究工作站"), encoding="utf-8")


def build(site, source=ROOT):
    quotes = read(site / "data/tw-quotes.json")
    root = site / "data/portfolio"
    catalog = {}
    for market in quotes["markets"]:
        days = dates_at(source, market)
        frame = {}
        for day in days:
            rows = read(source / market / (day + ".json.gz"))
            if not isinstance(rows, dict):
                raise ValueError("Invalid rolling close snapshot")
            frame[day] = rows
        filename = market + ".json.gz"
        data = gzip.compress(encode(frame), compresslevel=6, mtime=0)
        replace(root / filename, data)
        eligible = quotes["markets"][market]["securities"]
        seen = set()
        observations = 0
        for rows in frame.values():
            valid = {code for code, close in rows.items() if code in eligible
                     and type(close) in (int, float) and math.isfinite(close) and close > 0}
            seen.update(valid)
            observations += len(valid)
        catalog[market] = {"count": len(days), "first": days[0] if days else None, "last": days[-1] if days else None,
                           "securities": len(seen), "listedInCatalog": len(eligible), "observations": observations,
                           "bytes": len(data), "file": filename}
    replace(root / "index.json", encode({"version": 1, "basis": "raw-close", "markets": catalog}))
    print("Portfolio rolling coverage:", catalog)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    site = parser.parse_args().site
    build(site)
    install_shell(site)
