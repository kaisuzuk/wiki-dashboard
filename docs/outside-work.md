# ダッシュボードの外で行う作業の記録

リポジトリの作業は VSCode の Claude や Copilot など、ダッシュボードの外で AI と行う。その AI が、作業ごとに1つの小さな Markdown を共通の場所に書き、ダッシュボードがそれを Daily の作業ログに取り込む。Wiki の Claude への報告は要らない。

- 開始と終了の時刻：ユーザー共通のフック（Claude Code・Copilot CLI・VSCode の Copilot）が自動で書く。最初の指示が開始、応答の終わりが終了。前の応答の終わりから30分（`session_log.py` の `GAP`）あいた指示は別の作業にする。
- 作業名・進捗・残課題：ユーザー共通のスキル `work-log` に従って AI が書く。
- AI と一緒にやらない作業は、つぶやき（`- HH:MM 内容`）で残し、Wiki の Claude との整理で実績にする。

## 入れ方（1回だけ）

ダッシュボードと同じ WSL（Mac では同じ Mac）で実行する。

```bash
python3 <ダッシュボード>/server/wikidash/session_log.py install            # WSL・Mac の AI
python3 <ダッシュボード>/server/wikidash/session_log.py install --windows  # Windows 側の VSCode の Copilot にも入れる（WSL で1回実行）
```

- Claude Code：ユーザー設定 `~/.claude/settings.json` に UserPromptSubmit・Stop のフックを足す（ほかの設定は残す。2回実行しても重ならない）。スキルは `~/.claude/skills/work-log/SKILL.md`。
- Copilot（Copilot CLI と、WSL につないだ VSCode）：`~/.copilot/hooks/wikidash-log.json`（userPromptSubmitted・agentStop）とスキル `~/.copilot/skills/work-log/SKILL.md`（`COPILOT_HOME` があればその下）。
- Windows 側の VSCode の Copilot（`--windows`）：PowerShell 版 `session_log.ps1` を Windows の `%LOCALAPPDATA%\wikidash\` に写し、Windows のユーザーフォルダーの `.copilot/hooks/wikidash-log.json`（`powershell` のコマンド）とスキルを置く。Windows 側の AI は Windows の PowerShell だけで動き、記録を `%LOCALAPPDATA%\wikidash\sessions` に書く。スクリプトは本文を読んで `[scriptblock]::Create` で呼ぶので、PowerShell の実行ポリシーに左右されない。ユーザーフォルダーが見つからないときは `--windows-home /mnt/c/Users/<名前>`。
- VSCode のフックはプレビューの機能で、組織の設定で止められていることがある。フックが動かないときも、スキルに従って AI が `start` と `note --done` を書けば記録できる。

## 共通の場所

`~/.local/state/wikidash/sessions/`（WSL・Mac の AI。環境変数 `WIKIDASH_SESSIONS` で変える）と、Windows 側の AI の `%LOCALAPPDATA%\wikidash\sessions`。ダッシュボードはどちらも読む（WSL からは `/mnt/c/Users/*/AppData/Local/wikidash/sessions`）。設定ファイルの `[sessions] dirs = ["…", "…"]` で読む場所を決めることもできる。どちらも Wiki の外なので OneDrive には写らない。

```
sessions/2026-12-08/1405-search-api-abcdef12.md
```

```markdown
# 検索の改修

- リポジトリ: search-api
- 場所: /home/user/src/search-api
- AI: claude
- セッション: abcdef12-…
- 開始: 2026-12-08 14:05
- 終了: 2026-12-08 15:20
- 関連: 3_tasks/検索APIの改修.md

## 進捗

検索の並び順を直し、テストを通した

## 残課題

速さを測る
```

- `終了` がないものは応答中。`状態: 終わり` は AI が `note --done` で終えたもの。
- ダッシュボードが取り込むと `- 取り込み: <Daily のパス>` が付く。

## AI が実行するコマンド

```bash
# 作業名・進捗・残課題を書く（作業のまとまりが終わるたびに今の状態で書き直す）
python3 <ダッシュボード>/server/wikidash/session_log.py note --title "検索の改修" --summary "並び順を直した" --left "速さを測る" [--related 3_tasks/検索APIの改修.md]
# 作業を終える
python3 <ダッシュボード>/server/wikidash/session_log.py note --done
# フックのない AI が作業を始める
python3 <ダッシュボード>/server/wikidash/session_log.py start --title "検索の改修"
```

- `--summary -` なら標準入力から読む。
- Windows 側の AI は、スキルに書かれた PowerShell のコマンド（`note -Title … -Summary … -Left … [-Related …] [-Done]`、`start -Title …`）で書く。
- 書く先は、作業フォルダーのリポジトリ（`.git` のあるフォルダー）のまだ取り込まれていない最後の作業。なければ新しく作る。
- Claude Code のサンドボックスを使っている場合は、このコマンドと共通の場所への書き込みを許可する。

## Daily への取り込み

ダッシュボードが1分ごとに共通の場所を見て、書き終わったもの（応答の終わりから30分たった・`--done` で終えた・4時間たっても応答の終わりが来ない）を、開始した日の Daily の作業ログに、開始時刻の順の位置で書く。

```markdown
### 14:05〜15:20 search-api：検索の改修

- 関連: [検索基盤](../../2_projects/検索基盤/README.md)
- 進捗: 検索の並び順を直し、テストを通した
- 残課題: 速さを測る
```

- 見出しは `リポジトリ名：作業名`（作業名がなければリポジトリ名）。進捗・残課題がなければ `未記入`。応答の終わりが来なかったものは `（終了時刻未記録）`。
- 関連は、AI が書いた `関連`（Wiki のパス）、なければ案件 README の冒頭の `- リポジトリ: 名前, 名前` が合う案件、どちらもなければ `なし`。
- 作業フォルダーが Wiki の中のもの（ダッシュボードのターミナルの Claude）は取り込まない。
- 取り込みを止めるときは、設定ファイルに `[sessions] import = false`。
