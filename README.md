# Wiki ダッシュボード

Wiki（Markdown）を起点に、AI との協働・タスク管理・記録・情報の集約を1画面で行う自分専用ダッシュボード。

## 構成

| パス | 内容 |
|---|---|
| `server/wikidash/` | サーバー（Starlette ＋ uvicorn） |
| `web/src/` | 画面のソース（TypeScript ＋ Preact） |
| `web/static/` | 画面のビルド結果。サーバーがそのまま配信する（Git には入れない。`scripts/build-web.sh` で作る） |
| `tests/` | サーバーのテストと、架空のサンプル Wiki（`tests/fixtures/wiki/`） |
| `scripts/build-web.sh` | 画面のビルド（`web/static/` に出す） |
| `scripts/check.sh` | 取り込み後の確認（依存パッケージ・画面のビルド・テスト・起動） |

## 会社PCでの準備（初回）

1. uv を入れる：`curl -LsSf https://astral.sh/uv/install.sh | sh`。画面のビルドに Node.js（20 以上、npm つき）も入れる
2. リポジトリを WSL のホームに取得する：`git clone https://github.com/kaisuzuk/wiki-dashboard ~/wiki-dashboard`
3. Wiki 本体を WSL のホームに写す（OneDrive 側は以後、読むだけにする）
   ```bash
   rsync -a "/mnt/c/Users/<ユーザー名>/Desktop/workspace/wiki/" ~/wiki/
   ```
   rsync がなければ `sudo apt install rsync`。
4. 設定を置く：`mkdir -p ~/.config/wikidash && cp config.example.toml ~/.config/wikidash/config.toml` を実行し、パスを書き換える
5. 確認する：`scripts/check.sh`

本物の Wiki のコピーでの確認と、旧ダッシュボードからの乗り換えの手順は [docs/migration-check.md](docs/migration-check.md)。

## 起動

```bash
cd ~/wiki-dashboard
uv run wikidash
```

ブラウザで `http://localhost:8765/` を開く。

## 更新の取り込み

```bash
cd ~/wiki-dashboard && git pull && scripts/check.sh
```

## OneDrive への写し

- Wiki 本体の変更は、最後の変更から `delay_seconds` 秒後に OneDrive のフォルダーへ一方向に写す。サーバーを止めるときにも写す。
- 写すのは変わったファイルだけ。`.git` は写さない。
- OneDrive 側にだけ新しい変更があるファイルを見つけたら、何も写さずにステータスバーで知らせる。
- ステータスバーの「OneDrive」を押すと、すぐに写す。

## 開発（開発端末）

```bash
uv sync                       # Python の依存パッケージ
cd web && npm install         # 画面の依存パッケージ
npm run dev                   # 画面の開発サーバー（http://localhost:5173、API はサーバーへ中継）
npm run build                 # web/static にビルドする（scripts/build-web.sh と同じ）
uv run pytest -q              # テスト
```

## 守ること

- 個人情報・個人を特定する情報は AI に処理させない（匿名化した値を使う）。
- 認証情報・トークンはリポジトリ・Wiki・チャットに書かない。
- Git の履歴と AI の編集記録は Wiki（OneDrive への写し）の外に置く。
- 会社PCでは、AI はコミットしない。
