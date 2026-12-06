#!/usr/bin/env bash
set -euo pipefail
cd "$1"
find data/market -type f -name '*.json.gz' -print0 | sort -z | xargs -0 -r gzip -t
{
  sha256sum data/screener.json data/tw-quotes.json data/research/*.json data/market/index.json data/market/actions.json data/market/analysis.json
  find data/market -type f -name '*.json.gz' -print0 | sort -z | xargs -0 -r sha256sum
} > checksums.sha256
