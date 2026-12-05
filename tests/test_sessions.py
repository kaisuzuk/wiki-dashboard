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
def make(wiki, repo, tmp_path):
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
