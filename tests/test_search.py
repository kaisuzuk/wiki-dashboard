import subprocess
import unicodedata

import pytest
from starlette.testclient import TestClient

from wikidash import search as searching
from wikidash.app import create_app
from wikidash.config import Config, Repo

W = {"x-wikidash": "1"}


@pytest.fixture
def repo(tmp_path):
    r = tmp_path / "sample-repo"
    (r / "src").mkdir(parents=True)
    (r / "README.md").write_text("# サンプル\nログイン画面の説明\n", encoding="utf-8")
    (r / "src" / "login.py").write_text("def login():\n    return 'ログイン'\n", encoding="utf-8")
    (r / "build").mkdir()
    (r / "build" / "out.js").write_text("ログイン\n", encoding="utf-8")
    (r / ".env").write_text("ログイン=secret\n", encoding="utf-8")
    (r / "ignored.log").write_text("ログイン\n", encoding="utf-8")
    (r / ".gitignore").write_text("*.log\n", encoding="utf-8")
    return r


@pytest.fixture
def client(wiki, repo, tmp_path, monkeypatch):
    from wikidash.term.session import Session
    monkeypatch.setattr(Session, "available", lambda self: False)
    cfg = Config(wiki_root=wiki, port=8765, repos=(Repo("sample", "サンプル", repo),))
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        yield c


def test_wiki_files_hide_excluded_folders(client):
    files = client.get("/api/files").json()["files"]
    assert "3_tasks/性能測定.md" in files and "5_notes/設計メモ.md" in files
    assert not any(f.startswith(("0_inbox/", "99_secrets/", ".")) for f in files)


def test_full_text_search_in_wiki(client, wiki):
    r = client.get("/api/search", params={"q": "架空"}).json()
    paths = {x["path"] for x in r["results"]}
    assert "3_tasks/性能測定.md" in paths and r["matches"] >= r["files"] >= 1
    hit = next(x for x in r["results"] if x["path"] == "3_tasks/性能測定.md")["matches"][0]
    a, b = hit["ranges"][0]
    assert hit["text"][a:b] == "架空" and hit["line"] >= 1
    assert not any(p.startswith("99_secrets/") for p in paths)
    # 対象フォルダーで絞る
    only = client.get("/api/search", params={"q": "架空", "dir": "5_notes"}).json()
    assert {x["path"] for x in only["results"]} == {"5_notes/設計メモ.md"}
    # ファイルが変わったら読み直す
    (wiki / "5_notes" / "設計メモ.md").write_text("まったく別の本文、検索語ＸＹＺ\n", encoding="utf-8")
    assert client.get("/api/search", params={"q": "ＸＹＺ"}).json()["files"] == 1


def test_case_and_regex(client, wiki):
    (wiki / "5_notes" / "英語.md").write_text("Alpha beta\nALPHA\n", encoding="utf-8")
    assert client.get("/api/search", params={"q": "alpha", "dir": "5_notes"}).json()["matches"] == 2
    assert client.get("/api/search", params={"q": "alpha", "dir": "5_notes", "case": "1"}).json()["matches"] == 0
    assert client.get("/api/search", params={"q": "^AL.HA$", "dir": "5_notes", "regex": "1", "case": "1"}).json()["matches"] == 1
    assert client.get("/api/search", params={"q": "(", "regex": "1"}).status_code == 400
    # 「(」は文字として探すときは正規表現にしない
    assert client.get("/api/search", params={"q": "("}).status_code == 200


def test_nfd_file_name_is_found_as_nfc(client, wiki):
    name = unicodedata.normalize("NFD", "ガイド.md")
    (wiki / "5_notes" / name).write_text("濁点のファイル名\n", encoding="utf-8")
    assert "5_notes/ガイド.md" in client.get("/api/files").json()["files"]
    r = client.get("/api/search", params={"q": "濁点"}).json()
    assert [x["path"] for x in r["results"]] == ["5_notes/ガイド.md"]


def test_limit_marks_truncated(wiki):
    fs = searching.FileSet(wiki, ())
    files = [(f"a{i}.md", "x\n" * 10) for i in range(5)]
    r = searching.scan(files, searching.compile_pattern("x", False, False), limit=12)
    assert r["truncated"] and sum(len(x["matches"]) for x in r["results"]) == 12
    assert fs.root == wiki.resolve()


def test_runaway_regex_is_stopped(client, wiki, monkeypatch):
    monkeypatch.setattr(searching, "REGEX_TIMEOUT", 1.0)
    (wiki / "5_notes" / "長い行.md").write_text("a" * 40 + "!\n", encoding="utf-8")
    r = client.get("/api/search", params={"q": "(a+)+$", "regex": "1", "dir": "5_notes"})
    assert r.status_code == 400 and r.json()["error"] == "timeout"


def test_child_session_searches_its_repo(client, repo):
    run = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True)
    run("init", "-q")
    cid = client.post("/api/sessions", json={"repo": "sample", "agent": "claude", "title": "x"}, headers=W).json()["created"]
    files = client.get("/api/files", params={"session": cid}).json()["files"]
    # 未追跡も含み、.gitignore・隠しファイル・build は出さない
    assert set(files) == {"README.md", "src/login.py"}
    r = client.get("/api/search", params={"q": "ログイン", "session": cid}).json()
    assert {x["path"] for x in r["results"]} == {"README.md", "src/login.py"}
    # Wiki とは別
    assert not any(x["path"] == "README.md" for x in client.get("/api/search", params={"q": "ログイン"}).json()["results"])
    assert client.get("/api/files", params={"session": "nope"}).status_code == 404
