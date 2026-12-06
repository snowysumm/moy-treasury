#!/usr/bin/env bash
set -euo pipefail
dest=$1
mkdir -p "$dest/data/research"
cp .nojekyll index.html quotes.js commentary.js commentary.css research.js market-history.js market-history.css screener-factors.js screener.js screener.css portfolio-engine.js portfolio-paper.js portfolio-lab.js portfolio-lab.css workstation-core.js workstation.js workstation.css sw.js manifest.webmanifest icon-*.png "$dest/"
cp data/tw-quotes.json "$dest/data/"
for code in 0050 2330 6488 00679B; do
  cp "data/research/$code.json" "$dest/data/research/"
  if [[ -f "data/research/$code-facts.json" ]]; then
    cp "data/research/$code-facts.json" "$dest/data/research/"
  fi
done
cp data/research/model.json "$dest/data/research/"
cp display_ic_field_guide.pdf "$dest/"

python -m scripts.market_history build --dest "$dest/data/market"

python -m scripts.market_indicators "$dest/data/market"

python -m scripts.screener_publish "$dest"

python -m scripts.portfolio_publish "$dest"

cp portfolio-calendar.json "$dest/data/portfolio/calendar.json"

python -m scripts.workstation_publish "$dest"
