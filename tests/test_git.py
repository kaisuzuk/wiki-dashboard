import pytest
from starlette.testclient import TestClient

from wikidash.app import create_app
from wikidash.config import Config

W = {"x-wikidash": "1"}


@pytest.fixture
def client(wiki, tmp_path):
    cfg = Config(wiki_root=wiki, port=8765)
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        yield c


def init(client):
    r = client.post("/api/git/init", headers=W)
    assert r.status_code == 200 and r.json()["enabled"]
    return r.json()


def test_history_lives_outside_wiki(client, wiki, tmp_path):
    assert client.get("/api/git").json()["enabled"] is False
    info = init(client)
    assert info["dir"].startswith(str(tmp_path / "state"))
    assert not (wiki / ".git").exists()
    paths = {c["path"] for c in info["changes"]}
    assert "5_notes/設計メモ.md" in paths
    assert not any(p.startswith(("99_secrets", "0_inbox")) for p in paths)


def test_commit_selected_and_regenerate_indexes(client, wiki):
    init(client)
    r = client.post("/api/git/commit", json={"paths": ["3_tasks/性能測定.md"], "message": "最初"}, headers=W)
    assert r.status_code == 200, r.text
    body = r.json()
    assert "3_tasks/_index.md" in body["indexes"] and "3_tasks/_index.md" in body["files"]
    idx = (wiki / "3_tasks/_index.md").read_text(encoding="utf-8")
    assert "[性能測定](性能測定.md)" in idx and "_index" not in idx.split("\n", 3)[-1].split("全")[0]
    left = {c["path"] for c in client.get("/api/git").json()["changes"]}
    assert "3_tasks/性能測定.md" not in left and "5_notes/設計メモ.md" in left
    log = client.get("/api/git/log", params={"path": "3_tasks/性能測定.md"}).json()["commits"]
    assert log[0]["message"] == "最初"
    # 変更して、コミット済みと今を比べる
    (wiki / "3_tasks/性能測定.md").write_text("# 性能測定\n\n- 状態: done\n", encoding="utf-8")
    src = client.get("/api/git/source", params={"kind": "head", "path": "3_tasks/性能測定.md"}).json()
    assert "doing" in src["before"] and "done" in src["after"]
    # 2回目は索引が変わる（完了に移る）
    r = client.post("/api/git/commit", json={"paths": ["3_tasks/性能測定.md"], "message": ""}, headers=W)
    assert r.status_code == 200 and "3_tasks/_index.md" in r.json()["indexes"]
    assert r.json()["files"][-1] == "3_tasks/性能測定.md" or "3_tasks/性能測定.md" in r.json()["files"]
    sha = client.get("/api/git/log").json()["commits"][0]["sha"]
    src = client.get("/api/git/source", params={"kind": "commit", "sha": sha, "path": "3_tasks/性能測定.md"}).json()
    assert "doing" in src["before"] and "done" in src["after"]
    assert client.post("/api/git/commit", json={"paths": ["3_tasks/性能測定.md"]}, headers=W).status_code == 409


def test_save_history(client):
    init(client)
    f = client.get("/api/file", params={"path": "5_notes/設計メモ.md"}).json()
    client.put("/api/file", json={"path": f["path"], "text": "保存した本文\n", "baseHash": f["hash"]}, headers=W)
    saves = client.get("/api/git/saves").json()["saves"]
    assert saves[0]["path"] == "5_notes/設計メモ.md"
    src = client.get("/api/git/source", params={"kind": "save", "id": saves[0]["id"]}).json()
    assert src["before"] == f["text"] and src["after"] == "保存した本文\n"


def test_autosave_merges_consecutive_saves(client, monkeypatch):
    """同じファイルを続けて保存すると、最初の保存から5分のあいだは1件にまとめる。"""
    init(client)
    path = "5_notes/設計メモ.md"
    f = client.get("/api/file", params={"path": path}).json()
    now = [1000.0]
    monkeypatch.setattr("wikidash.wiki.git.time.time", lambda: now[0])

    def put(text):
        h = client.get("/api/file", params={"path": path}).json()["hash"]
        assert client.put("/api/file", json={"path": path, "text": text, "baseHash": h}, headers=W).status_code == 200

    put("一\n")
    now[0] += 2
    put("一二\n")
    now[0] += 200
    put("一二三\n")
    saves = [s for s in client.get("/api/git/saves").json()["saves"] if s["path"] == path]
    assert len(saves) == 1 and saves[0]["at"] == 1202.0 and saves[0]["since"] == 1000.0
    src = client.get("/api/git/source", params={"kind": "save", "id": saves[0]["id"]}).json()
    assert src["before"] == f["text"] and src["after"] == "一二三\n"
    now[0] += 120  # 最初の保存から5分を過ぎたら別の記録
    put("一二三四\n")
    saves = [s for s in client.get("/api/git/saves").json()["saves"] if s["path"] == path]
    assert len(saves) == 2
    now[0] += 1
    put("一二三\n")  # まとめた結果が元の内容と同じなら記録は残さない
    assert len([s for s in client.get("/api/git/saves").json()["saves"] if s["path"] == path]) == 1


def test_claude_turn_records_changed_files(client, wiki):
    init(client)
    hook = lambda ev: client.post("/api/claude/hook", json={"hook_event_name": ev, "session_id": "s1", "prompt": "メモを直して"}, headers=W)
    hook("UserPromptSubmit")
    (wiki / "5_notes/設計メモ.md").write_text("Claude が書いた\n", encoding="utf-8")
    hook("Stop")
    turns = client.get("/api/git/claude").json()["turns"]
    assert turns[0]["prompt"] == "メモを直して"
    assert turns[0]["files"] == [{"path": "5_notes/設計メモ.md", "kind": "modified"}]
    src = client.get("/api/git/source", params={"kind": "claude", "id": turns[0]["id"], "path": "5_notes/設計メモ.md"}).json()
    assert src["after"] == "Claude が書いた\n" and src["before"] != src["after"]
    # 何も変えなかった応答は記録しない
    hook("UserPromptSubmit")
    hook("Stop")
    assert len(client.get("/api/git/claude").json()["turns"]) == 1


def test_claude_terminal_gets_hook_settings(client):
    claude = client.app.state.terms.get("claude").profile
    assert claude.command[1] == "--settings" and claude.command[2].endswith("claude-settings.json")


def test_file_history_merges_with_counts(client, wiki):
    init(client)
    client.post("/api/git/commit", json={"paths": ["5_notes/設計メモ.md"], "message": "最初"}, headers=W)
    f = client.get("/api/file", params={"path": "5_notes/設計メモ.md"}).json()
    client.put("/api/file", json={"path": f["path"], "text": f["text"] + "追記1\n追記2\n", "baseHash": f["hash"]}, headers=W)
    h = client.get("/api/git/file", params={"path": "5_notes/設計メモ.md"}).json()
    assert [e["type"] for e in h["entries"]] == ["save", "commit"]
    assert (h["entries"][0]["added"], h["entries"][0]["removed"]) == (2, 0)
    assert h["head"] == {"added": 2, "removed": 0}


def test_auto_files_are_hidden_and_committed_together(client, wiki):
    """自動で作り直すファイル（_index.md）は変更の一覧に出さず、ほかのファイルのコミットに一緒に入れる"""
    init(client)
    (wiki / "5_notes/_index.md").write_text("# 手で作った一覧\n", encoding="utf-8")
    assert "5_notes/_index.md" not in {c["path"] for c in client.get("/api/git").json()["changes"]}
    r = client.post("/api/git/commit", json={"paths": ["3_tasks/性能測定.md"], "message": "x"}, headers=W)
    assert "5_notes/_index.md" in r.json()["files"]
    from wikidash.review import is_auto, needs_review
    assert is_auto("3_tasks/_index.md") and not is_auto("3_tasks/性能測定.md")
    assert not needs_review("2_projects/_index.md") and is_auto("ダッシュボード.md", ("ダッシュボード.md",))
