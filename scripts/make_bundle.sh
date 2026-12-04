#!/usr/bin/env bash
# 会社PCへ渡す Git バンドルを作る。出力：dist/wiki-dashboard.bundle
set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p dist
git bundle create dist/wiki-dashboard.bundle HEAD main
git bundle verify dist/wiki-dashboard.bundle >/dev/null 2>&1
echo "dist/wiki-dashboard.bundle（$(git rev-parse --short main)）"
