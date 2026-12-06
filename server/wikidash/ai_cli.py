"""親（Wiki）の AI が子セッションを作るためのコマンド（MCP の代わりにローカルの API を呼ぶ）。

標準ライブラリだけで動かす。
    python ai_cli.py <ポート> repos
    python ai_cli.py <ポート> new --repo <id> --title <作業名> [--related <Wiki のパス>] [--prompt <指示>] [--agent claude|copilot]
"""

import argparse
import json
import sys
import urllib.error
import urllib.request


def call(port: int, method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        data=json.dumps(body).encode() if body is not None else None,
        headers={"content-type": "application/json", "x-wikidash": "1"},
        method=method,
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())


def main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="wikidash-ai", description="Wiki ダッシュボードの子セッションを作る")
    p.add_argument("port", type=int)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("repos", help="作業先のリポジトリと AI の一覧")
    n = sub.add_parser("new", help="子セッションを作る（画面がその作業に切り替わる）")
    n.add_argument("--repo", required=True)
    n.add_argument("--title", required=True)
    n.add_argument("--related")
    n.add_argument("--prompt", default="")
    n.add_argument("--agent", default="claude")
    a = p.parse_args(argv)
    try:
        if a.cmd == "repos":
            info = call(a.port, "GET", "/api/sessions")
            for r in info["repos"]:
                print(f"{r['id']}\t{r['name']}\t{r['path']}{'' if r['exists'] else '（フォルダーがない）'}")
            print("AI: " + ", ".join(x["id"] for x in info["agents"]))
            return 0
        info = call(a.port, "POST", "/api/sessions",
                    {"repo": a.repo, "agent": a.agent, "title": a.title, "related": a.related, "prompt": a.prompt})
        print(f"子セッションを作りました（id {info['created']}）。画面がその作業に切り替わります。")
        return 0
    except urllib.error.HTTPError as e:
        print(f"作れませんでした：{e.read().decode('utf-8', 'replace')}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"ダッシュボードにつながりません：{e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
