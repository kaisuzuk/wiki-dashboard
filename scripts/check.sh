#!/usr/bin/env bash
# 取り込み後の確認：依存パッケージの導入、画面のビルド、テスト、サンプル Wiki での起動確認をまとめて行う。
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v uv >/dev/null 2>&1; then
  echo "uv が見つからない。次で入れてから、もう一度実行する："
  echo "  curl -LsSf https://astral.sh/uv/install.sh | sh"
  exit 1
fi

echo "== 依存パッケージ"
uv sync --frozen --quiet

echo "== 画面のビルド"
scripts/build-web.sh

echo "== テスト"
uv run pytest -q

echo "== 起動確認（サンプル Wiki のコピーを使う）"
tmp="$(mktemp -d)"
trap 'kill "${pid:-0}" 2>/dev/null || true; rm -rf "$tmp"' EXIT
cp -r tests/fixtures/wiki "$tmp/wiki"
uv run wikidash --config "$tmp/none.toml" --wiki "$tmp/wiki" --port 18765 >"$tmp/server.log" 2>&1 &
pid=$!
for _ in $(seq 1 50); do
  if curl -sf http://localhost:18765/api/health >/dev/null; then
    curl -sf -o /dev/null http://localhost:18765/ && echo "OK：サーバーと画面を確認した"
    exit 0
  fi
  sleep 0.2
done
echo "NG：サーバーが起動しない"
cat "$tmp/server.log"
exit 1
