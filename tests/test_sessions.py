import pytest
from starlette.testclient import TestClient

from wikidash.app import create_app
from wikidash.config import Config, Repo, load

W = {"x-wikidash": "1"}


@pytest.fixture
def repo(tmp_path):
    r = tmp_path / "sample-repo"
    (r / "src").mkdir(parents=True)
    (r / "README.md").write_text("# サンプル\n", encoding="utf-8")
    (r / "src" / "main.py").write_text("print('hello')\n", encoding="utf-8")
    (r / ".env").write_text("SECRET=x\n", encoding="utf-8")
    (r / "node_modules").mkdir()
    return r


@pytest.fixture
def make(wiki, repo, tmp_path, monkeypatch):
    from wikidash.term.session import Session
    monkeypatch.setattr(Session, "available", lambda self: False)  # 本物の claude・copilot は起動しない

    def mk():
        cfg = Config(wiki_root=wiki, port=8765, repos=(Repo("sample", "サンプル", repo),))
        return TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765")
    return mk


def test_create_child_session_and_terminal(make):
    with make() as c:
        info = c.get("/api/sessions").json()
        assert info["repos"][0]["id"] == "sample" and info["repos"][0]["exists"]
        assert {a["id"] for a in info["agents"]} == {"claude", "copilot"}
        r = c.post("/api/sessions", json={"repo": "sample", "agent": "copilot", "title": "  ログイン画面の修正 ", "related": "3_tasks/性能測定.md"}, headers=W)
        assert r.status_code == 200, r.text
        child = r.json()["children"][0]
        assert child["title"] == "ログイン画面の修正" and child["related"] == "3_tasks/性能測定.md"
        term = c.app.state.terms.get(child["term"])
        assert term.profile.command[0] == "copilot" and term.profile.cwd.name == "sample-repo"
        assert any(t["id"] == child["term"] for t in c.get("/api/terminals").json()["terminals"])
        # 起動するコマンドは画面から決められない
        assert c.post("/api/sessions", json={"repo": "sample", "agent": "bash"}, headers=W).status_code == 400
        assert c.post("/api/sessions", json={"repo": "nope", "agent": "claude"}, headers=W).status_code == 400
        assert c.post("/api/sessions", json={"repo": "sample", "agent": "claude"}).status_code == 403
    # 起動し直しても一覧は残る
    with make() as c:
        children = c.get("/api/sessions").json()["children"]
        assert len(children) == 1 and c.app.state.terms.get(children[0]["term"]) is not None
        assert c.delete(f"/api/sessions/{children[0]['id']}", headers=W).status_code == 200
        assert c.get("/api/sessions").json()["children"] == []
        assert c.app.state.terms.get(children[0]["term"]) is None


def test_claude_child_gets_hooks(make):
    with make() as c:
        child = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["children"][0]
        assert c.app.state.terms.get(child["term"]).profile.command[1] == "--settings"


def test_repo_files_are_read_only_and_hide_secrets(make):
    with make() as c:
        names = [e["name"] for e in c.get("/api/repo/tree", params={"repo": "sample"}).json()["entries"]]
        assert "README.md" in names and "src" in names and ".env" not in names and "node_modules" not in names
        f = c.get("/api/repo/file", params={"repo": "sample", "path": "src/main.py"}).json()
        assert f["text"] == "print('hello')\n" and not f["binary"]
        assert c.get("/api/repo/file", params={"repo": "sample", "path": ".env"}).status_code == 400
        assert c.get("/api/repo/file", params={"repo": "sample", "path": "../x"}).status_code == 400
        assert c.get("/api/repo/tree", params={"repo": "nope"}).status_code == 404


def test_hook_outside_wiki_is_ignored(make, wiki, repo):
    with make() as c:
        c.post("/api/git/init", headers=W)
        hook = lambda ev: c.post("/api/claude/hook", json={"hook_event_name": ev, "session_id": "r", "prompt": "p", "cwd": str(repo)}, headers=W)
        hook("UserPromptSubmit")
        (wiki / "5_notes/設計メモ.md").write_text("人が書いた\n", encoding="utf-8")
        hook("Stop")
        assert c.get("/api/git/claude").json()["turns"] == []


def test_config_repos(tmp_path, wiki):
    cfg = tmp_path / "c.toml"
    cfg.write_text(f'[[repo]]\npath = "{tmp_path}"\n\n[[repo]]\nname = "別名"\npath = "{tmp_path}"\n\n[git]\ncopilot_hooks = false\n', encoding="utf-8")
    c = load(["--config", str(cfg), "--wiki", str(wiki)])
    assert [r.name for r in c.repos] == [tmp_path.name, "別名"] and len({r.id for r in c.repos}) == 2
    assert c.copilot_hooks is False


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


def test_handoff_and_first_prompt(make, wiki):
    with make() as c:
        r = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "完了番号のずれを直す",
                                          "related": "3_tasks/性能測定.md", "prompt": "テストが通るように直す"}, headers=W).json()
        child = r["children"][0]
        store = c.app.state.sessions
        text = store.handoff_path(store.get(child["id"])).read_text(encoding="utf-8")
        assert "完了番号のずれを直す" in text and "テストが通るように直す" in text and "# 性能測定" in text and "Wiki は編集しない" in text
        term = c.app.state.terms.get(child["term"])
        assert term.once_args == (text,)  # 最初の起動のときだけ、引き継ぎの本文を最初の指示として渡す
        # Claude Code にはフォルダーを足さない（起動のたびに信頼するか聞かれるため）。報告は最後の応答で受け取る
        assert "--add-dir" not in term.profile.command and term.env["WIKIDASH_CHILD"] == child["id"]
        assert "この返答そのもの" in store.report_request(store.get(child["id"]))
        # 親（Wiki）の Claude には子の作り方を教える
        parent = c.app.state.terms.get("claude").profile.command
        assert "--append-system-prompt" in parent and "ai_cli.py" in parent[parent.index("--append-system-prompt") + 1]


def test_finish_without_running_ai_closes_at_once(make):
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "copilot", "title": "x"}, headers=W).json()["created"]
        r = c.post(f"/api/sessions/{cid}/finish", json={"outcome": "paused"}, headers=W)
        assert r.status_code == 200 and r.json()["children"] == []


def test_report_hook_completes_child(make):
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
        store = c.app.state.sessions
        child = store.get(cid)
        store.set_state(child, "reporting", "done")
        hook = lambda: c.post("/api/claude/hook", json={"hook_event_name": "Stop", "session_id": "k", "child": cid, "cwd": "/tmp"}, headers=W)
        hook()  # 報告がまだなければ待つ
        assert store.get(cid) is not None
        store.report_path(child).parent.mkdir(parents=True, exist_ok=True)
        store.report_path(child).write_text("## 結果\n\n直した\n", encoding="utf-8")
        hook()
        for _ in range(20):
            if store.get(cid) is None:
                break
            import time
            time.sleep(0.05)
        assert store.get(cid) is None


def _wait_gone(store, cid):
    import time
    for _ in range(40):
        if store.get(cid) is None:
            return True
        time.sleep(0.05)
    return False


def test_report_as_last_reply(make):
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
        store = c.app.state.sessions
        child = store.get(cid)
        store.set_state(child, "reporting", "done")
        c.post("/api/claude/hook", json={"hook_event_name": "Stop", "session_id": "k", "child": cid, "cwd": "/tmp",
                                         "message": "## 結果\n\n直した"}, headers=W)
        assert _wait_gone(store, cid)


def test_last_message_from_transcript(tmp_path):
    import json
    from wikidash.claude_hook import last_message
    t = tmp_path / "t.jsonl"
    t.write_text("\n".join(json.dumps(r) for r in [
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "前の応答"}]}},
        {"type": "user", "message": {"content": "報告して"}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "終えます"}]}},
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "x"}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "## 結果\n直した"}]}},
    ]), encoding="utf-8")
    assert last_message({"transcript_path": str(t)}) == "終えます\n\n## 結果\n直した"
    assert last_message({"last_assistant_message": "a"}) == "a"


def test_repo_changes_since_start(make, repo):
    import subprocess
    run = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True)
    run("init", "-q")
    run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", "-A")
    run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init")
    (repo / "README.md").write_text("# サンプル\n始める前の変更\n", encoding="utf-8")  # 始める前の変更は出さない
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
        assert c.get(f"/api/repo/changes?session={cid}").json() == {"git": True, "since": "start", "changes": []}
        (repo / "src" / "main.py").write_text("print('hi')\nprint('bye')\n", encoding="utf-8")
        (repo / "new.txt").write_text("new\n", encoding="utf-8")
        run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", "new.txt")
        run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "AI のコミット")
        ch = {x["path"]: x for x in c.get(f"/api/repo/changes?session={cid}").json()["changes"]}
        assert set(ch) == {"src/main.py", "new.txt"}
        assert ch["new.txt"]["kind"] == "added" and ch["src/main.py"]["added"] == 2 and ch["src/main.py"]["removed"] == 1
        d = c.get(f"/api/repo/diff?session={cid}&path=src/main.py").json()
        assert d["before"] == "print('hello')\n" and d["after"].endswith("bye')\n")
        assert c.get(f"/api/repo/diff?session={cid}&path=../x").status_code == 400
        # AI の応答ごとの変更
        hook = lambda ev: c.post("/api/claude/hook", json={"hook_event_name": ev, "session_id": "z", "child": cid, "cwd": str(repo), "prompt": "直して"}, headers=W)
        hook("UserPromptSubmit")
        (repo / "src" / "main.py").write_text("print('hi')\n", encoding="utf-8")
        hook("Stop")
        turns = c.get(f"/api/repo/turns?session={cid}").json()["turns"]
        assert len(turns) == 1 and turns[0]["prompt"] == "直して" and turns[0]["files"][0]["path"] == "src/main.py"
        d = c.get(f"/api/repo/diff?session={cid}&path=src/main.py&kind=turn&id={turns[0]['id']}").json()
        assert d["before"].endswith("bye')\n") and d["after"] == "print('hi')\n"
        # コミット
        commits = c.get(f"/api/repo/log?session={cid}").json()["commits"]
        assert commits[0]["message"] == "AI のコミット" and commits[0]["files"] == [{"path": "new.txt", "kind": "added", "added": 1, "removed": 0}]
        d = c.get(f"/api/repo/diff?session={cid}&path=new.txt&kind=commit&id={commits[0]['sha']}").json()
        assert d["before"] is None and d["after"] == "new\n"
        # ファイル履歴
        h = c.get(f"/api/repo/history?session={cid}&path=src/main.py").json()
        assert h["start"] == {"added": 1, "removed": 1} and [e["type"] for e in h["entries"]] == ["turn", "commit"]
        # リポジトリのインデックスは変えない
        assert subprocess.run(["git", "-C", str(repo), "diff", "--cached", "--name-only"], capture_output=True, text=True).stdout == ""


def test_child_finishes_by_itself(make, monkeypatch):
    from wikidash import ai_cli
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
        store = c.app.state.sessions
        assert "finish --outcome done" in store.handoff_path(store.get(cid)).read_text(encoding="utf-8")
        from wikidash.term.session import Session
        monkeypatch.setattr(Session, "running", property(lambda self: True))  # 子の AI が動いている
        monkeypatch.setattr(Session, "write", lambda self, data: None)
        r = c.post(f"/api/sessions/{cid}/finish", json={"outcome": "done", "by": "ai"}, headers=W)
        assert r.status_code == 200 and store.get(cid).state == "reporting"
        c.post("/api/claude/hook", json={"hook_event_name": "Stop", "session_id": "k", "child": cid, "cwd": "/tmp", "message": "## 結果"}, headers=W)
        assert _wait_gone(store, cid)
    monkeypatch.delenv("WIKIDASH_CHILD", raising=False)
    assert ai_cli.main(["1", "finish"]) == 1  # 子セッションの外では使えない（WIKIDASH_CHILD がない）


def test_report_is_submitted_to_parent(make, monkeypatch, wiki):
    """報告を親に貼り付けたあと、親の応答が始まるまで Enter を押す"""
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
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
        c.post(f"/api/sessions/{cid}/finish", json={"outcome": "done", "by": "ai"}, headers=W)
        c.post("/api/claude/hook", json={"hook_event_name": "Stop", "session_id": "k", "child": cid, "cwd": "/tmp", "message": "## 結果\n直した"}, headers=W)
        import time
        for _ in range(60):
            if any(t == "\r" and sid == "claude" for sid, t in sent):
                break
            time.sleep(0.05)
        c.post("/api/claude/hook", json={"hook_event_name": "UserPromptSubmit", "session_id": "p", "cwd": str(wiki), "prompt": "報告"}, headers=W)
        time.sleep(2.5)
        to_parent = [t for sid, t in sent if sid == "claude"]
        assert "## 結果\n直した" in to_parent[0] and to_parent[0].startswith("\x1b[200~")
        assert to_parent.count("\r") == 1  # 親が受け取ったら押し直さない


def test_ai_status_from_hooks(make, wiki):
    """フックから AI の作業状況（応答中・今していること・ToDo・許可待ち・入力待ち）を持つ"""
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
        h = lambda path, **b: c.post(path, json={"session_id": "s", "child": cid, "cwd": "/tmp", **b}, headers=W)
        h("/api/claude/hook", hook_event_name="UserPromptSubmit", prompt="テストを直して")
        h("/api/ai/hook", hook_event_name="PreToolUse", tool_name="Bash", tool_input={"command": "python3 -m unittest", "description": "テストを実行"})
        h("/api/ai/hook", hook_event_name="PostToolUse", tool_name="TodoWrite", tool_input={"todos": [
            {"content": "原因を調べる", "activeForm": "原因を調べています", "status": "completed"},
            {"content": "直す", "activeForm": "直しています", "status": "in_progress"}]})
        it = next(i for i in c.get("/api/ai").json()["items"] if i["session"] == cid)
        assert it["prompt"] == "テストを直して" and it["tool"] == "コマンド：テストを実行"
        assert [t["status"] for t in it["todos"]] == ["completed", "in_progress"]
        assert it["state"] == "stopped"  # テストでは AI のプロセスを起動しない
        h("/api/ai/hook", hook_event_name="Notification", message="Claude needs your permission to use Bash")
        h("/api/claude/hook", hook_event_name="Stop")
        from wikidash.ai_status import AiStatus
        a = AiStatus()
        a.update("t", {"hook_event_name": "UserPromptSubmit", "prompt": "p"})
        assert a.update("t", {"hook_event_name": "Notification", "message": "許可"})["state"] == "waiting"
        assert a.update("t", {"hook_event_name": "Stop"})["state"] == "idle"
        assert a.update("t", {"hook_event_name": "Notification", "message": "入力待ち"}) is None
        a.update("t", {"hook_event_name": "PostToolUse", "tool_name": "TaskCreate", "tool_input": {"subject": "調べる"}, "task_id": "1"})
        a.update("t", {"hook_event_name": "PostToolUse", "tool_name": "TaskUpdate", "tool_input": {"taskId": "1", "status": "completed"}})
        assert a.get("t")["todos"] == [{"id": "1", "content": "調べる", "active": "", "status": "completed"}]


def _daily(wiki):
    import datetime as dt
    d = dt.date.today()
    y, w, _ = d.isocalendar()
    return wiki / "1_daily" / f"{y}-W{w:02d}" / f"{d.isoformat()}.md"


def test_server_records_work_without_browser(make, wiki):
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "copilot", "title": "ログイン画面の修正", "related": "3_tasks/性能測定.md"}, headers=W).json()["created"]
        text = _daily(wiki).read_text(encoding="utf-8")
        assert "〜 ログイン画面の修正\n" in text and "- 関連: [性能測定](../../3_tasks/性能測定.md)" in text
        c.post(f"/api/sessions/{cid}/finish", json={"outcome": "paused"}, headers=W)
        text = _daily(wiki).read_text(encoding="utf-8")
        assert "ログイン画面の修正（中断）" in text and "〜 ログイン画面の修正\n" not in text


def test_child_ai_resumes_after_restart(make):
    with make() as c:
        cid = c.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
        c.post("/api/claude/hook", json={"hook_event_name": "UserPromptSubmit", "session_id": "abc-123", "child": cid, "cwd": "/tmp", "prompt": "p"}, headers=W)
        assert c.app.state.sessions.get(cid).ai_session == "abc-123"
    with make() as c:
        s = c.app.state.terms.get(c.app.state.sessions.get(cid).term_id)
        assert s.once_args == ("--resume", "abc-123")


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
