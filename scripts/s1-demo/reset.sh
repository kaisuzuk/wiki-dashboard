#!/usr/bin/env bash
# S1 の動作確認を最初からやり直すため、確認用の Wiki とサンプルを作業前に戻す。
#   scripts/s1-demo/reset.sh [Wiki のフォルダー（/tmp の下だけ）] [サンプルリポジトリの場所]
# - Wiki を tests/fixtures/wiki から作り直し、シナリオのタスクを置く（setup.sh）
# - その Wiki の Git 履歴（AI の編集・保存・確認待ちの記録も）、作業のタブ、引き継ぎと AI の応答の記録を消す
# - サンプルリポジトリを最初の版に作り直す
# ダッシュボードのサーバーは、終わったあとで起動し直す。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dash="$(cd "$here/../.." && pwd)"
wiki="${1:-/tmp/wiki-sample}"
repo="${2:-/tmp/sample-todo}"
state="${HOME}/.local/state/wikidash"

real="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$wiki")"
case "$real" in
  /tmp/*|/private/tmp/*) ;;
  *) echo "確認用の Wiki は /tmp の下だけを作り直せます: ${real}" >&2; exit 1 ;;
esac

tag="$(python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest()[:6])' "$real")"
history="${state}/git/$(basename "$real")-${tag}.git"
rm -rf "$history" "${state}/sessions.json" "${state}/handoff" "${state}/repo-turns" "$wiki"
cp -R "$dash/tests/fixtures/wiki" "$wiki"
"$here/setup.sh" "$wiki" "$repo"
echo "作業前に戻しました（消した Git 履歴: ${history}）。サーバーを起動し直してください。"
