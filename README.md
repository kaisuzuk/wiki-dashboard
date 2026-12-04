# Wiki ダッシュボード

Wiki（Markdown）を起点に、AIとの協働・タスク管理・記録・情報の集約を1画面で行う自分専用ダッシュボード。

## 構成

| パス | 内容 |
|---|---|
| `server/wikidash/` | Python サーバー（標準ライブラリのみ） |
| `web/static/` | 画面（HTML/CSS/JS）。サーバーがそのまま配信する |
| `tests/` | サーバーのテスト（`unittest`） |
| `scripts/` | 受け渡し用バンドル作成など |
| `docs/` | 設計メモ |

Wiki のデータはこのリポジトリに含めない。起動時に Wiki のフォルダを指定する。

## 動作環境

- サーバー：WSL の Python 3.12 以上（追加パッケージなし）
- 画面：Windows のブラウザ（外部 CDN に依存しない）

## 起動

```bash
python3 -m server.wikidash --wiki /path/to/wiki --port 8765
```

ブラウザで `http://localhost:8765/` を開く。`/api/health` で動作確認できる。

既定値は環境変数でも指定できる：`WIKIDASH_WIKI`、`WIKIDASH_PORT`。
サーバーは `127.0.0.1` にだけ待ち受ける。

## テスト

```bash
python3 -m unittest discover -s tests -t .
```

## 開発の流れ

- 開発端末で実装し、`scripts/make_bundle.sh` で Git バンドルを作って会社PCへ渡す。
- 会社PCでの取り込み：
  - 初回：`git clone wiki-dashboard.bundle wiki-dashboard`
  - 2回目以降：`git pull /path/to/wiki-dashboard.bundle main`
- 会社PCでは、AI はコミットしない。

## 守ること

- 個人情報・個人を特定する情報は AI に処理させない（匿名化した値を使う）。
- 認証情報・トークンはリポジトリ・Wiki・チャットに書かない。
- Git の履歴と AI の編集記録は Wiki の外に置く。
