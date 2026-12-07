"""AI が Wiki ダッシュボードに作業を知らせるコマンド（MCP の代わりにローカルの API を呼ぶ）。

標準ライブラリだけで動かす。
    python ai_cli.py <ポート> start --title <作業名> [--related <Wiki のパス>]
        ダッシュボードの外（VSCode など）の作業の記録を、今日の Daily に書き始める
    python ai_cli.py <ポート> done --title <作業名> [--report-file <パス>|-] [--outcome done|paused] [--related <Wiki のパス>]
        その作業の記録を終え、報告（ファイル、- は標準入力）を親（Wiki）の Claude に渡して Daily とタスクの更新を頼む
    python ai_cli.py <ポート> repos
    python ai_cli.py <ポート> new --repo <id> --title <作業名> [--related <Wiki のパス>] [--prompt <指示>] [--agent claude|copilot]
    python ai_cli.py <ポート> finish --outcome done|paused   （子セッションの AI が、自分の作業を終えるとき）
"""

import argparse
import json
import os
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
    p = argparse.ArgumentParser(prog="wikidash-ai", description="Wiki ダッシュボードに作業の始まりと終わりを知らせる")
    p.add_argument("port", type=int)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("start", help="作業の記録を今日の Daily に書き始める（記録中の作業は同じ時刻で終える）")
    s.add_argument("--title", required=True)
    s.add_argument("--related", help="Wiki の中のタスクのパス（例：3_tasks/検索APIの改修.md）")
    d = sub.add_parser("done", help="作業の記録を終え、報告を親の Claude に渡す")
    d.add_argument("--title", required=True, help="start と同じ作業名")
    d.add_argument("--report-file", help="報告を書いたファイル。- なら標準入力から読む")
    d.add_argument("--outcome", choices=("done", "paused"), default="done")
    d.add_argument("--related", help="Wiki の中のタスクのパス")
    sub.add_parser("repos", help="作業先のリポジトリと AI の一覧")
    n = sub.add_parser("new", help="子セッションを作る（画面がその作業に切り替わる）")
    n.add_argument("--repo", required=True)
    n.add_argument("--title", required=True)
    n.add_argument("--related")
    n.add_argument("--prompt", default="")
    n.add_argument("--agent", default="claude")
    f = sub.add_parser("finish", help="子セッションの作業を終える（作業記録を終え、この応答の最後の文章を報告として親に渡す）")
    f.add_argument("--outcome", choices=("done", "paused"), default="done")
    f.add_argument("--session", default=os.environ.get("WIKIDASH_CHILD"))
    a = p.parse_args(argv)
    try:
        if a.cmd == "start":
            r = call(a.port, "POST", "/api/work/start", {"title": a.title, "related": a.related})
            print(f"作業「{r['title']}」の記録を {r['daily']} に書き始めました。終えたら done で知らせてください。")
            return 0
        if a.cmd == "done":
            report = None
            if a.report_file == "-":
                report = sys.stdin.read()
            elif a.report_file:
                with open(a.report_file, encoding="utf-8") as f:
                    report = f.read()
            r = call(a.port, "POST", "/api/work/done",
                     {"title": a.title, "report": report, "outcome": a.outcome, "related": a.related})
            print(("作業の記録を終えました。" if r["stopped"] else f"「{a.title}」は記録中ではありませんでした。")
                  + ("報告を親の Claude に渡しました。" if r["delivered"] else "親の Claude に渡せませんでした（ダッシュボードの Wiki のターミナルで Claude が使えるか確かめてください）。"))
            return 0 if r["delivered"] else 1
        if a.cmd == "repos":
            info = call(a.port, "GET", "/api/sessions")
            for r in info["repos"]:
                print(f"{r['id']}\t{r['name']}\t{r['path']}{'' if r['exists'] else '（フォルダーがない）'}")
            print("AI: " + ", ".join(x["id"] for x in info["agents"]))
            return 0
        if a.cmd == "finish":
            if not a.session:
                print("子セッションの中で実行してください（WIKIDASH_CHILD がありません）", file=sys.stderr)
                return 1
            call(a.port, "POST", f"/api/sessions/{a.session}/finish", {"outcome": a.outcome, "by": "ai"})
            print("作業を終える準備ができました。このあと、報告をこの応答の最後の文章として書いてください。書き終わると親に渡ります。")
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
