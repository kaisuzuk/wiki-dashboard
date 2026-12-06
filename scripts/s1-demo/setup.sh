#!/usr/bin/env bash
# S1（確認と切り戻し・セッションのタブ）の動作確認を用意する。
#   scripts/s1-demo/setup.sh <Wiki のフォルダー> [サンプルリポジトリの場所]
# - サンプルリポジトリ（架空の TODO 管理。done の番号が1つずれる不具合がある）を作り直す
# - Wiki に、そのリポジトリの不具合を直すタスクを置く（予定日は今日）
# - 確認用の設定ファイル /tmp/wikidash-s1.toml を書く（[[repo]] にサンプルとこのリポジトリ）
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dash="$(cd "$here/../.." && pwd)"
wiki="${1:?Wiki のフォルダーを指定する}"
repo="${2:-/tmp/sample-todo}"
today="$(date +%F)"

rm -rf "$repo"
mkdir -p "$repo"
cp "$here/todo.py" "$here/test_todo.py" "$here/README.md" "$repo/"
(
  cd "$repo"
  git init -q
  git -c user.name=sample -c user.email=sample@localhost add -A
  git -c user.name=sample -c user.email=sample@localhost commit -qm "最初の版"
)

mkdir -p "$wiki/3_tasks"
cat > "$wiki/3_tasks/TODOアプリの完了番号ずれ.md" <<MD
# TODOアプリの完了番号ずれ

- 状態: doing
- 予定日: $today
- 案件: [サンプル案件A](../2_projects/サンプル案件A/README.md)

## 内容

sample-todo の \`python3 todo.py done 1\` で、1番目ではなく2番目が完了になる。

## メモ

MD

cat > /tmp/wikidash-s1.toml <<TOML
[[repo]]
name = "sample-todo"
path = "$repo"

[[repo]]
name = "wiki-dashboard"
path = "$dash"
TOML

echo "用意しました: リポジトリ ${repo}、タスク ${wiki}/3_tasks/TODOアプリの完了番号ずれ.md、設定 /tmp/wikidash-s1.toml"
