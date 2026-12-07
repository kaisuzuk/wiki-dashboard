import pytest
from starlette.testclient import TestClient

from wikidash.app import create_app
from wikidash.config import Config, load

W = {"x-wikidash": "1"}


@pytest.fixture
def make(wiki, tmp_path, monkeypatch):
    from wikidash.term.session import Session
    monkeypatch.setattr(Session, "available", lambda self: False)  # 本物の claude・copilot は起動しない

    def mk():
        cfg = Config(wiki_root=wiki, port=8765)
        return TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765")
    return mk


def test_hook_outside_wiki_is_ignored(make, wiki, tmp_path):
    outside = tmp_path / "repo"
    outside.mkdir()
    with make() as c:
        c.post("/api/git/init", headers=W)
        hook = lambda ev: c.post("/api/claude/hook", json={"hook_event_name": ev, "session_id": "r", "prompt": "p", "cwd": str(outside)}, headers=W)
        hook("UserPromptSubmit")
        (wiki / "5_notes/設計メモ.md").write_text("人が書いた\n", encoding="utf-8")
        hook("Stop")
        assert c.get("/api/git/claude").json()["turns"] == []


def test_config_copilot_hooks(tmp_path, wiki):
    cfg = tmp_path / "c.toml"
    cfg.write_text("[git]\ncopilot_hooks = false\n", encoding="utf-8")
    assert load(["--config", str(cfg), "--wiki", str(wiki)]).copilot_hooks is False


def test_parent_gets_how_to_record(make):
    with make() as c:
        cmd = c.app.state.terms.get("claude").profile.command
        guide = cmd[cmd.index("--append-system-prompt") + 1]
        assert "ai_cli.py" in guide and " start --title" in guide


def test_ai_status_from_hooks(make, wiki):
    """フックから AI の作業状況（応答中・今していること・ToDo・許可待ち・入力待ち）を持つ"""
    with make() as c:
        h = lambda path, **b: c.post(path, json={"session_id": "s", "cwd": str(wiki), **b}, headers=W)
        h("/api/claude/hook", hook_event_name="UserPromptSubmit", prompt="テストを直して")
        h("/api/ai/hook", hook_event_name="PreToolUse", tool_name="Bash", tool_input={"command": "python3 -m unittest", "description": "テストを実行"})
        h("/api/ai/hook", hook_event_name="PostToolUse", tool_name="TodoWrite", tool_input={"todos": [
            {"content": "原因を調べる", "activeForm": "原因を調べています", "status": "completed"},
            {"content": "直す", "activeForm": "直しています", "status": "in_progress"}]})
        it = next(i for i in c.get("/api/ai").json()["items"] if i["term"] == "claude")
        assert it["session"] == "wiki" and it["prompt"] == "テストを直して" and it["tool"] == "コマンド：テストを実行"
        assert [t["status"] for t in it["todos"]] == ["completed", "in_progress"]
        assert it["state"] == "stopped"  # テストでは AI のプロセスを起動しない
        # Wiki の外で動く AI のフックは扱わない
        c.post("/api/claude/hook", json={"session_id": "o", "cwd": "/tmp", "hook_event_name": "UserPromptSubmit", "prompt": "外"}, headers=W)
        assert next(i for i in c.get("/api/ai").json()["items"] if i["term"] == "claude")["prompt"] == "テストを直して"
        from wikidash.ai_status import AiStatus
        a = AiStatus()
        a.update("t", {"hook_event_name": "UserPromptSubmit", "prompt": "p"})
        assert a.update("t", {"hook_event_name": "Notification", "message": "許可"})["state"] == "waiting"
        assert a.update("t", {"hook_event_name": "Stop"})["state"] == "idle"
        assert a.update("t", {"hook_event_name": "Notification", "message": "入力待ち"}) is None
        a.update("t", {"hook_event_name": "PostToolUse", "tool_name": "TaskCreate", "tool_input": {"subject": "調べる"}, "task_id": "1"})
        a.update("t", {"hook_event_name": "PostToolUse", "tool_name": "TaskUpdate", "tool_input": {"taskId": "1", "status": "completed"}})
        assert a.get("t")["todos"] == [{"id": "1", "content": "調べる", "active": "", "status": "completed"}]


def test_report_is_submitted_to_parent(make, monkeypatch, wiki):
    """報告を親に貼り付けたあと、親の応答が始まるまで Enter を押す"""
    import threading
    import time
    from wikidash.term.session import Session
    sent: list[tuple[str, str]] = []

    async def send(self, text, timeout=20.0):
        sent.append((self.profile.id, text))
        return True
    monkeypatch.setattr(Session, "available", lambda self: True)
    monkeypatch.setattr(Session, "running", property(lambda self: True))
    monkeypatch.setattr(Session, "send", send)
    monkeypatch.setattr(Session, "write", lambda self, data: sent.append((self.profile.id, data)))
    with make() as c:
        def prompted():
            for _ in range(60):
                if any(t == "\r" and sid == "claude" for sid, t in sent):
                    break
                time.sleep(0.05)
            c.post("/api/claude/hook", json={"hook_event_name": "UserPromptSubmit", "session_id": "p", "cwd": str(wiki), "prompt": "報告"}, headers=W)
        th = threading.Thread(target=prompted)
        th.start()
        r = c.post("/api/work/done", json={"title": "x", "report": "## 結果\n直した"}, headers=W)
        th.join()
        assert r.json()["delivered"] is True
        to_parent = [t for sid, t in sent if sid == "claude"]
        assert "## 結果\n直した" in to_parent[0] and to_parent[0].startswith("\x1b[200~")
        assert to_parent.count("\r") == 1  # 親が受け取ったら押し直さない


def test_copilot_hooks_file(tmp_path, monkeypatch, wiki):
    import orjson
    from wikidash.app import copilot_hooks
    monkeypatch.setenv("COPILOT_HOME", str(tmp_path / "cp"))
    p = copilot_hooks(8765)
    data = orjson.loads(p.read_bytes())
    assert p == tmp_path / "cp/hooks/wikidash.json"
    assert set(data["hooks"]) == {"UserPromptSubmit", "Stop"} and data["hooks"]["Stop"][0]["bash"].endswith("8765 copilot")


def test_copilot_turn_is_labeled(make, wiki):
    with make() as c:
        c.post("/api/git/init", headers=W)
        hook = lambda ev: c.post("/api/claude/hook", json={"hook_event_name": ev, "session_id": "cp", "prompt": "p", "cwd": str(wiki), "agent": "copilot"}, headers=W)
        hook("UserPromptSubmit")
        (wiki / "3_tasks/性能測定.md").write_text("Copilot が書いた\n", encoding="utf-8")
        hook("Stop")
        assert c.get("/api/git/claude").json()["turns"][0]["agent"] == "copilot"
        assert "3_tasks/性能測定.md" in {r["path"] for r in c.get("/api/git").json()["review"]}


def test_worklog_start_and_stop():
    from wikidash import worklog
    t = "# 2026-12-06\n\n## 予定\n\n## 作業ログ\n\n### 09:00〜 朝の作業\n\n- 関連: なし\n- 進捗: 未記入\n- 残課題: 未記入\n\n## 下書き（M365 Copilot日報）\n"
    t2 = worklog.start_entry(t, "10:15", "調査", None)
    assert "### 09:00〜10:15 朝の作業" in t2 and "### 10:15〜 調査" in t2
    assert t2.index("### 10:15〜 調査") < t2.index("## 下書き")
    assert worklog.stop_entry(t2, "11:00", title="別の作業") == t2  # 記録中が別の作業なら終えない
    assert "### 10:15〜11:00 調査（中断）" in worklog.stop_entry(t2, "11:00", pause=True, title="調査")
    assert worklog.related_link("1_daily/2026-W49/2026-12-06.md", "2_projects/案件A/README.md") == "[案件A](../../2_projects/案件A/README.md)"


def test_worklog_never_zero_minutes():
    from wikidash import worklog
    t = worklog.start_entry("# d\n\n## 作業ログ\n", "10:00", "A", None)
    assert "### 10:00〜10:01 A" in worklog.stop_entry(t, "10:00")


def test_worklog_working_and_unknown_end():
    from wikidash import worklog
    t = worklog.start_entry("# d\n\n## 作業ログ\n", "10:00", "A", None)
    assert "- 進捗: 作業中" in t
    assert "### 10:00〜10:30 A\n\n- 関連: なし\n- 進捗: 未記入" in worklog.stop_entry(t, "10:30")
    for h in ("### 09:00〜 B（終了時刻未記録）", "### 09:00〜（終了時刻未記録） B"):
        assert worklog.running(f"# d\n\n## 作業ログ\n\n{h}\n\n- 進捗: 未記入\n") is None


def test_work_outside_dashboard(make, monkeypatch, wiki):
    """ai_cli.py start / done：ダッシュボードの外の作業を記録し、報告を親の Claude に渡す"""
    import datetime as dt
    from wikidash.app import daily_path
    from wikidash.term.session import Session
    started: list[tuple] = []
    monkeypatch.setattr(Session, "available", lambda self: True)
    monkeypatch.setattr(Session, "start", lambda self: started.append((self.profile.id, self.once_args)))
    daily = wiki / daily_path(dt.date.today())
    with make() as c:
        assert c.post("/api/work/start", json={"title": " 検索の改修 ", "related": "3_tasks/性能測定.md"}).status_code == 403
        assert c.post("/api/work/start", json={"title": ""}, headers=W).status_code == 400
        assert c.post("/api/work/start", json={"title": "x", "related": "99_secrets/a.md"}, headers=W).status_code == 400
        r = c.post("/api/work/start", json={"title": " 検索の改修 ", "related": "3_tasks/性能測定.md"}, headers=W)
        assert r.status_code == 200 and r.json()["title"] == "検索の改修"
        text = daily.read_text(encoding="utf-8")
        assert "〜 検索の改修\n\n- 関連: [性能測定](" in text and "- 進捗: 作業中" in text
        r = c.post("/api/work/done", json={"title": "検索の改修", "report": "## 結果\n直した", "outcome": "paused"}, headers=W)
        assert r.json() == {"stopped": True, "delivered": True}
        assert "検索の改修（中断）" in daily.read_text(encoding="utf-8")
        pid, args = started[0]
        assert pid == "claude" and "## 結果\n直した" in args[0] and "「検索の改修（中断）」" in args[0] and "work-session" in args[0]
        # 記録中でなくても報告は渡す
        assert c.post("/api/work/done", json={"title": "別の作業"}, headers=W).json() == {"stopped": False, "delivered": True}


def test_ai_cli_start_and_done(tmp_path, monkeypatch, capsys):
    from wikidash import ai_cli
    calls = []
    monkeypatch.setattr(ai_cli, "call", lambda port, method, path, body=None: calls.append((path, body)) or (
        {"title": body["title"], "daily": "1_daily/d.md"} if path.endswith("start") else {"stopped": True, "delivered": True}))
    assert ai_cli.main(["8765", "start", "--title", "A", "--related", "3_tasks/a.md"]) == 0
    rep = tmp_path / "r.md"
    rep.write_text("## 結果\nできた\n", encoding="utf-8")
    assert ai_cli.main(["8765", "done", "--title", "A", "--report-file", str(rep)]) == 0
    assert calls == [("/api/work/start", {"title": "A", "related": "3_tasks/a.md"}),
                     ("/api/work/done", {"title": "A", "report": "## 結果\nできた\n", "outcome": "done", "related": None})]


def test_interrupt_returns_to_idle():
    """Ctrl+C・Esc で中断すると Stop のフックが来ないので、ターミナルの入力から入力待ちに戻す"""
    from wikidash.ai_status import AiStatus
    a = AiStatus()
    assert a.interrupted("t") is None
    a.update("t", {"hook_event_name": "UserPromptSubmit", "prompt": "p"})
    assert a.interrupted("t")["state"] == "idle"
    assert a.interrupted("t") is None  # 入力待ちのときは変えない
    assert a.update("t", {"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {}})["state"] == "running"
