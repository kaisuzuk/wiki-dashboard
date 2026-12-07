"""Claude Code のフック（UserPromptSubmit・Stop）から呼ばれ、ダッシュボードに知らせる。

標準ライブラリだけで動かす。ダッシュボードが止まっていても Claude Code の邪魔をしないよう、失敗しても何も出さずに終わる。
使い方：python claude_hook.py <ポート> [claude|copilot|lint]（フックの JSON を標準入力で受け取る）
lint は Write・Edit のあとに呼び、書いた Wiki のファイルの形式に問題があれば、標準エラーに出して終了コード 2 で Claude に返す。
"""

import json
import re
import sys
import urllib.request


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


def post(port: int, path: str, body: dict) -> dict:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json", "x-wikidash": "1"},
        method="POST",
    )
    return json.loads(urllib.request.urlopen(req, timeout=8).read() or b"{}")


def lint(port: int, data: dict) -> int:
    """書いたファイルの形式の問題を Claude に返す（問題がなければ何も出さない）。"""
    inp = data.get("tool_input") if isinstance(data.get("tool_input"), dict) else {}
    issues = post(port, "/api/lint/hook", {"file_path": inp.get("file_path"), "cwd": data.get("cwd")}).get("issues") or []
    if not issues:
        return 0
    lines = [f"{i['path']}:{i['line']} [{i['level']}] {i['message']}" for i in issues[:20]]
    print("Wiki の形式に合わないところがあります。直してください（規則は Wiki の Skill「edit-notes」「work-session」）。\n" + "\n".join(lines), file=sys.stderr)
    return 2


def main() -> None:
    try:
        port = int(sys.argv[1])
        data = json.loads(sys.stdin.read() or "{}")
        if len(sys.argv) > 2 and sys.argv[2] == "lint":
            sys.exit(lint(port, data))
        event = data.get("hook_event_name")
        body = {k: data.get(k) for k in ("hook_event_name", "session_id", "prompt", "cwd")}
        body["session_id"] = data.get("session_id") or data.get("sessionId")  # Copilot CLI は sessionId
        body["agent"] = sys.argv[2] if len(sys.argv) > 2 else "claude"
        path = "/api/claude/hook"
        if event in ("PreToolUse", "PostToolUse", "Notification"):  # 作業状況だけ（Wiki の記録はしない）
            path = "/api/ai/hook"
            body.update(tool(data))
        post(port, path, body)
    except SystemExit:
        raise
    except Exception:
        pass


if __name__ == "__main__":
    main()
