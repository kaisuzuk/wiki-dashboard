#!/usr/bin/env bash
# 画面をビルドして web/static に出す。依存は web/package-lock.json のとおりに入れる。
set -euo pipefail
cd "$(dirname "$0")/../web"

if ! command -v npm >/dev/null 2>&1; then
  echo "npm が見つからない。Node.js（20 以上）を入れてから、もう一度実行する。"
  exit 1
fi

npm ci --no-audit --no-fund --loglevel=error
npm run build --silent
