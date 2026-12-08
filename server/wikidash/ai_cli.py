"""AI が Wiki ダッシュボードに作業を知らせるコマンド（MCP の代わりにローカルの API を呼ぶ）。

標準ライブラリだけで動かす。
    python ai_cli.py <ポート> start --title <作業名> [--related <Wiki のパス>]
        作業の記録を今日の Daily に書き始める（Wiki の Claude が使う。Wiki の外の AI の作業は session_log.py で記録する）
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
    p = argparse.ArgumentParser(prog="wikidash-ai", description="Wiki ダッシュボードに作業の始まりを知らせる")
    p.add_argument("port", type=int)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("start", help="作業の記録を今日の Daily に書き始める（記録中の作業は同じ時刻で終える）")
    s.add_argument("--title", required=True)
    s.add_argument("--related", help="Wiki の中のタスクのパス（例：3_tasks/検索APIの改修.md）")
    a = p.parse_args(argv)
    try:
        if a.cmd == "start":
            r = call(a.port, "POST", "/api/work/start", {"title": a.title, "related": a.related})
            print(f"作業「{r['title']}」の記録を {r['daily']} に書き始めました。")
            return 0
        return 2
    except urllib.error.HTTPError as e:
        print(f"受け付けられませんでした：{e.read().decode('utf-8', 'replace')}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"ダッシュボードにつながりません：{e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
