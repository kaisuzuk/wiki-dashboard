"""Claude Code のフック（UserPromptSubmit・Stop）から呼ばれ、ダッシュボードに知らせる。

標準ライブラリだけで動かす。ダッシュボードが止まっていても Claude Code の邪魔をしないよう、失敗しても何も出さずに終わる。
使い方：python claude_hook.py <ポート> [claude|copilot]（フックの JSON を標準入力で受け取る）
"""

import json
import os
import sys
import urllib.request


def main() -> None:
    try:
        port = int(sys.argv[1])
        data = json.loads(sys.stdin.read() or "{}")
        body = {k: data.get(k) for k in ("hook_event_name", "session_id", "prompt", "cwd")}
        body["agent"] = sys.argv[2] if len(sys.argv) > 2 else "claude"
        body["child"] = os.environ.get("WIKIDASH_CHILD")  # ダッシュボードの子セッションなら、その id
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/claude/hook",
            data=json.dumps(body).encode(),
            headers={"content-type": "application/json", "x-wikidash": "1"},
            method="POST",
        )
        urllib.request.urlopen(req, timeout=10).read()
    except Exception:
        pass


if __name__ == "__main__":
    main()
