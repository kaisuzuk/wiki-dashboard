"""AI の作業状況（F-15・F-17）：ターミナルごとに、応答中・許可待ち・入力待ちと、今していること・ToDo を持つ。

Claude Code のフック（UserPromptSubmit・PreToolUse・PostToolUse・Notification・Stop）から更新する。
メモリにだけ持つ（サーバーを起動し直すと消える）。
"""

from __future__ import annotations

import time

TEXT_MAX = 120
TODO_MAX = 30

# 今していることとして出すツールの名前
TOOL_LABEL = {
    "Bash": "コマンド", "Read": "読む", "Edit": "編集", "MultiEdit": "編集", "Write": "書く", "Grep": "検索", "Glob": "ファイルを探す",
    "WebFetch": "ページを読む", "WebSearch": "Web 検索", "Task": "サブエージェント", "Agent": "サブエージェント",
    "TodoWrite": "ToDo を更新", "TaskCreate": "ToDo を追加", "TaskUpdate": "ToDo を更新", "NotebookEdit": "ノートブック編集",
}


def _short(value, limit: int = TEXT_MAX) -> str:
    s = " ".join(str(value or "").split())
    return s if len(s) <= limit else s[: limit - 1] + "…"


def describe_tool(name: str, inp: dict) -> str:
    """ツールの呼び出しを1行にする（コマンドは説明があれば説明、なければ先頭だけ）。"""
    label = TOOL_LABEL.get(name, name)
    target = inp.get("description") or inp.get("file_path") or inp.get("notebook_path") or inp.get("pattern") \
        or inp.get("url") or inp.get("query") or inp.get("subject") or inp.get("command") or ""
    return _short(f"{label}：{target}" if target else label)


class AiStatus:
    def __init__(self) -> None:
        self.items: dict[str, dict] = {}  # ターミナルの id → 状況

    def _get(self, term: str) -> dict:
        return self.items.setdefault(term, {"term": term, "state": "idle", "since": time.time(), "prompt": "", "tool": "",
                                            "notice": "", "todos": [], "finished": None})

    def update(self, term: str, body: dict) -> dict | None:
        """フックの内容で更新する。変わったら、変わった後の状況を返す。"""
        event = body.get("hook_event_name")
        it = self._get(term)
        now = time.time()
        if event == "UserPromptSubmit":
            it.update(state="running", since=now, prompt=_short(body.get("prompt")), tool="", notice="", finished=None)
        elif event == "PreToolUse":
            inp = body.get("tool_input") if isinstance(body.get("tool_input"), dict) else {}
            it.update(state="running", tool=describe_tool(str(body.get("tool_name") or ""), inp), notice="")
        elif event == "PostToolUse":
            self._todos(it, str(body.get("tool_name") or ""), body)
        elif event == "Notification":
            msg = _short(body.get("message"))
            # 許可の確認などで止まっている。応答が終わったあとの「入力待ち」の知らせは状態を変えない
            if it["state"] == "running":
                it.update(state="waiting", notice=msg)
            else:
                return None
        elif event == "Stop":
            it.update(state="idle", tool="", notice="", finished=now)
        else:
            return None
        return dict(it)

    def _todos(self, it: dict, name: str, body: dict) -> None:
        inp = body.get("tool_input") if isinstance(body.get("tool_input"), dict) else {}
        if name == "TodoWrite" and isinstance(inp.get("todos"), list):
            it["todos"] = [{"id": str(i), "content": _short(t.get("content") or t.get("activeForm")), "active": _short(t.get("activeForm")),
                            "status": t.get("status") if t.get("status") in ("pending", "in_progress", "completed") else "pending"}
                           for i, t in enumerate(inp["todos"][:TODO_MAX]) if isinstance(t, dict)]
        elif name == "TaskCreate":
            tid = str(body.get("task_id") or len(it["todos"]) + 1)
            it["todos"] = [*it["todos"], {"id": tid, "content": _short(inp.get("subject") or inp.get("description")),
                                          "active": _short(inp.get("activeForm")), "status": "pending"}][-TODO_MAX:]
        elif name == "TaskUpdate":
            tid = str(inp.get("taskId") or inp.get("id") or "")
            for t in it["todos"]:
                if t["id"] == tid:
                    if inp.get("status") in ("pending", "in_progress", "completed"):
                        t["status"] = inp["status"]
                    if inp.get("status") == "deleted":
                        it["todos"] = [x for x in it["todos"] if x["id"] != tid]
                    break

    def interrupted(self, term: str) -> dict | None:
        """ターミナルで Ctrl+C か Esc が押されたとき。応答中・許可待ちなら入力待ちに戻す（中断では Stop のフックが来ない）。

        中断でなかったら、次のフック（PreToolUse など）でまた応答中になる。
        """
        it = self.items.get(term)
        if it is None or it["state"] not in ("running", "waiting"):
            return None
        it.update(state="idle", tool="", notice="")
        return dict(it)

    def stopped(self, term: str) -> None:
        """AI のプロセスが終わった・消えたとき"""
        self.items.pop(term, None)

    def get(self, term: str) -> dict | None:
        return self.items.get(term)
