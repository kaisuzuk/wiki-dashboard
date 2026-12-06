"""Claude Code のフック（UserPromptSubmit・Stop）から呼ばれ、ダッシュボードに知らせる。

標準ライブラリだけで動かす。ダッシュボードが止まっていても Claude Code の邪魔をしないよう、失敗しても何も出さずに終わる。
使い方：python claude_hook.py <ポート> [claude|copilot]（フックの JSON を標準入力で受け取る）
"""

import json
import os
import sys
import urllib.request


MESSAGE_MAX = 20000


def last_message(data: dict) -> str:
    """応答の最後の文章。フックに入っていなければ、会話の記録（JSONL）の最後の assistant の文章を読む。"""
    text = data.get("last_assistant_message")
    if isinstance(text, str) and text.strip():
        return text[:MESSAGE_MAX]
    path = data.get("transcript_path")
    if not isinstance(path, str) or not os.path.isfile(path):
        return ""
    with open(path, encoding="utf-8", errors="replace") as f:
        lines = f.readlines()[-400:]
    for line in reversed(lines):
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        msg = rec.get("message") if isinstance(rec, dict) else None
        if rec.get("type") != "assistant" or not isinstance(msg, dict):
            continue
        content = msg.get("content")
        parts = [content] if isinstance(content, str) else [c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text"]
        text = "\n".join(p for p in parts if p).strip()
        if text:
            return text[:MESSAGE_MAX]
    return ""


def main() -> None:
    try:
        port = int(sys.argv[1])
        data = json.loads(sys.stdin.read() or "{}")
        body = {k: data.get(k) for k in ("hook_event_name", "session_id", "prompt", "cwd")}
        body["agent"] = sys.argv[2] if len(sys.argv) > 2 else "claude"
        body["child"] = os.environ.get("WIKIDASH_CHILD")  # ダッシュボードの子セッションなら、その id
        if body["child"] and data.get("hook_event_name") == "Stop":
            body["message"] = last_message(data)  # 子の報告は最後の応答として受け取る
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
