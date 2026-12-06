"""Claude Code のフック（UserPromptSubmit・Stop）から呼ばれ、ダッシュボードに知らせる。

標準ライブラリだけで動かす。ダッシュボードが止まっていても Claude Code の邪魔をしないよう、失敗しても何も出さずに終わる。
使い方：python claude_hook.py <ポート> [claude|copilot]（フックの JSON を標準入力で受け取る）
"""

import json
import os
import re
import sys
import urllib.request


MESSAGE_MAX = 20000


def _texts(content) -> list[str]:
    if isinstance(content, str):
        return [content]
    return [c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text"]


def _is_prompt(rec: dict) -> bool:
    """利用者の指示（ツールの結果ではない user の記録）"""
    content = (rec.get("message") or {}).get("content")
    return rec.get("type") == "user" and bool([t for t in _texts(content) if t.strip()])


def last_message(data: dict) -> str:
    """この応答で AI が書いた文章（最後の指示のあとの assistant の文章をつなげたもの）。

    会話の記録（transcript_path）が読めなければ、フックに入っている最後の文章を使う。
    """
    path = data.get("transcript_path")
    if isinstance(path, str) and os.path.isfile(path):
        with open(path, encoding="utf-8", errors="replace") as f:
            lines = f.readlines()[-600:]
        parts: list[str] = []
        for line in reversed(lines):
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if not isinstance(rec, dict):
                continue
            if _is_prompt(rec):
                break
            if rec.get("type") == "assistant" and isinstance(rec.get("message"), dict):
                text = "\n".join(t for t in _texts(rec["message"].get("content")) if t).strip()
                if text:
                    parts.append(text)
        if parts:
            return "\n\n".join(reversed(parts))[-MESSAGE_MAX:]
    text = data.get("last_assistant_message")
    return text[:MESSAGE_MAX] if isinstance(text, str) else ""


TOOL_KEYS = ("description", "file_path", "notebook_path", "pattern", "url", "query", "subject", "activeForm", "taskId", "id", "status", "todos")


def tool(data: dict) -> dict:
    """作業状況に要るところだけを送る（コマンドは先頭だけ。ファイルの中身は送らない）。"""
    inp = data.get("tool_input") if isinstance(data.get("tool_input"), dict) else {}
    out = {k: inp[k] for k in TOOL_KEYS if k in inp}
    if isinstance(inp.get("command"), str):
        out["command"] = inp["command"][:120]
    res = data.get("tool_response")
    task_id = None
    if isinstance(res, dict):
        task = res.get("task") if isinstance(res.get("task"), dict) else res
        task_id = task.get("id") or task.get("taskId")
    if task_id is None and res is not None:
        m = re.search(r"#(\d+)", json.dumps(res, ensure_ascii=False))
        task_id = m.group(1) if m else None
    return {"tool_name": data.get("tool_name"), "tool_input": out, "task_id": task_id, "message": data.get("message")}


def main() -> None:
    try:
        port = int(sys.argv[1])
        data = json.loads(sys.stdin.read() or "{}")
        event = data.get("hook_event_name")
        body = {k: data.get(k) for k in ("hook_event_name", "session_id", "prompt", "cwd")}
        body["session_id"] = data.get("session_id") or data.get("sessionId")  # Copilot CLI は sessionId
        body["agent"] = sys.argv[2] if len(sys.argv) > 2 else "claude"
        body["child"] = os.environ.get("WIKIDASH_CHILD")  # ダッシュボードの子セッションなら、その id
        if body["child"] and event == "Stop":
            body["message"] = last_message(data)  # 子の報告は最後の応答として受け取る
        path = "/api/claude/hook"
        if event in ("PreToolUse", "PostToolUse", "Notification"):  # 作業状況だけ（Wiki の記録はしない）
            path = "/api/ai/hook"
            body.update(tool(data))
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            data=json.dumps(body).encode(),
            headers={"content-type": "application/json", "x-wikidash": "1"},
            method="POST",
        )
        urllib.request.urlopen(req, timeout=10).read()
    except Exception:
        pass


if __name__ == "__main__":
    main()
