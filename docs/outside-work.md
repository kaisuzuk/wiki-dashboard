# ダッシュボードの外で行う作業の記録と報告

リポジトリの作業は VSCode の Claude や Copilot など、ダッシュボードの外で行う。作業の始まりと終わりは、その AI が `ai_cli.py` を実行してダッシュボードに知らせる。ダッシュボードは今日の Daily の作業ログに記録を書き、終わったときは報告を親（Wiki のターミナルの Claude）に渡して、Daily とタスクの更新を頼む。

## コマンド

`<ダッシュボード>` はこのリポジトリの場所、`8765` はダッシュボードのポート。ダッシュボードは `127.0.0.1` で待ち受けるので、同じ WSL（Mac では同じ Mac）の中から実行する。

```bash
# 始める：今日の Daily の作業ログに `### HH:MM〜 作業名` を書く（記録中の作業は同じ時刻で終える）
python3 <ダッシュボード>/server/wikidash/ai_cli.py 8765 start --title "検索APIの改修" --related 3_tasks/検索APIの改修.md

# 終える：その作業名の記録を終え、報告を親の Claude に渡す
python3 <ダッシュボード>/server/wikidash/ai_cli.py 8765 done --title "検索APIの改修" --report-file report.md
python3 <ダッシュボード>/server/wikidash/ai_cli.py 8765 done --title "検索APIの改修" --outcome paused --report-file - < report.md
```

- `--title` は `start` と `done` で同じにする。`done` は、記録中の作業がその作業名のときだけ記録を終える（違えば記録はそのままにして、報告だけを渡す）。
- `--related` は Wiki の中のパス（Wiki のフォルダーからの相対パス）。
- `--outcome paused` は中断。作業名に「（中断）」が付く。
- 報告は AI がファイルに書いて渡す（`-` なら標準入力）。上限は 50,000 文字。報告を受けた親は、Wiki の Skill「work-session」の「終了」に従って Daily の進捗・残課題を書く。
- 親の Claude が動いていなければ、報告を最初の指示にして起動する。渡せなかったときは終了コード 1。
- 画面は Wiki に戻り、親のターミナルを開いて知らせを出す。

## 作業するリポジトリの AI への指示の例

作業するリポジトリの `CLAUDE.md`（Copilot なら `.github/copilot-instructions.md`）に書いておく。

```markdown
## 作業の記録（Wiki ダッシュボード）

- 作業を始めるとき：`python3 <ダッシュボード>/server/wikidash/ai_cli.py 8765 start --title "<作業名>" [--related <Wiki のタスクのパス>]`
- 作業を終えるとき：報告（どのタスクをどこまでやったか、残っていること）を `report.md` に書き、
  `python3 <ダッシュボード>/server/wikidash/ai_cli.py 8765 done --title "<作業名>" --report-file report.md` を実行する。
  中断のときは `--outcome paused` を付ける。
```

Claude Code のサンドボックスを使っている場合は、このコマンドと `127.0.0.1` への接続を許可する設定を、その作業場所の設定に入れる。

## API

- `POST /api/work/start`：`{title, related?}`。返り値 `{title, daily}`。
- `POST /api/work/done`：`{title, report?, outcome: done|paused, related?}`。返り値 `{stopped, delivered}`。
- どちらも書き込みの API と同じく `x-wikidash: 1` ヘッダーが要る。
