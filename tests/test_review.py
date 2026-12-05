import pytest
from starlette.testclient import TestClient

from wikidash.app import create_app
from wikidash.config import Config

W = {"x-wikidash": "1"}
TASK = "3_tasks/性能測定.md"


@pytest.fixture
def client(wiki, tmp_path):
    cfg = Config(wiki_root=wiki, port=8765)
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        assert c.post("/api/git/init", headers=W).status_code == 200
        yield c


def turn(client, edit, prompt="タスクを直して"):
    hook = lambda ev: client.post("/api/claude/hook", json={"hook_event_name": ev, "session_id": "s1", "prompt": prompt}, headers=W)
    hook("UserPromptSubmit")
    edit()
    hook("Stop")


def pending(client):
    return {r["path"]: r for r in client.get("/api/git").json()["review"]}


def test_ai_edit_waits_for_review_and_reverts(client, wiki):
    original = (wiki / TASK).read_text(encoding="utf-8")
    turn(client, lambda: (wiki / TASK).write_text("# 性能測定\n\n- 状態: done\n", encoding="utf-8"))
    turn(client, lambda: (wiki / TASK).write_text("# 性能測定\n\n- 状態: dropped\n", encoding="utf-8"), "やっぱり中止")
    item = pending(client)[TASK]
    assert item["kind"] == "modified" and item["prompts"] == ["タスクを直して", "やっぱり中止"]
    # 比べる前は、AI が最初に書き換える前の内容
    src = client.get("/api/git/source", params={"kind": "review", "path": TASK}).json()
    assert src["before"] == original and "dropped" in src["after"]
    r = client.post("/api/review/revert", json={"path": TASK}, headers=W)
    assert r.status_code == 200
    assert (wiki / TASK).read_text(encoding="utf-8") == original
    assert TASK not in pending(client)
    # 戻したことは保存履歴にも残る
    assert client.get("/api/git/saves").json()["saves"][0]["path"] == TASK


def test_approve_keeps_content(client, wiki):
    turn(client, lambda: (wiki / TASK).write_text("承認する内容\n", encoding="utf-8"))
    assert client.post("/api/review/approve", json={"paths": [TASK]}, headers=W).json()["approved"] == [TASK]
    assert TASK not in pending(client)
    assert (wiki / TASK).read_text(encoding="utf-8") == "承認する内容\n"


def test_new_file_revert_deletes_and_daily_is_auto(client, wiki):
    new = "3_tasks/新しいタスク.md"
    daily = next((wiki / "1_daily").rglob("*.md")).relative_to(wiki).as_posix()

    def edit():
        (wiki / new).write_text("- 状態: planned\n", encoding="utf-8")
        with (wiki / daily).open("a", encoding="utf-8") as f:
            f.write("\n追記\n")

    turn(client, edit)
    items = pending(client)
    assert items[new]["kind"] == "added" and daily not in items
    client.post("/api/review/revert", json={"path": new}, headers=W)
    assert not (wiki / new).exists()


def test_revert_daily_to_before_claude_turn(client, wiki):
    daily = next((wiki / "1_daily").rglob("*.md")).relative_to(wiki).as_posix()
    original = (wiki / daily).read_text(encoding="utf-8")
    turn(client, lambda: (wiki / daily).write_text("書き換え\n", encoding="utf-8"))
    tid = client.get("/api/git/claude").json()["turns"][0]["id"]
    r = client.post("/api/review/revert", json={"path": daily, "source": "claude", "id": tid}, headers=W)
    assert r.status_code == 200 and (wiki / daily).read_text(encoding="utf-8") == original


def test_undone_by_ai_drops_from_review(client, wiki):
    original = (wiki / TASK).read_text(encoding="utf-8")
    turn(client, lambda: (wiki / TASK).write_text("一時的\n", encoding="utf-8"))
    turn(client, lambda: (wiki / TASK).write_text(original, encoding="utf-8"))
    assert TASK not in pending(client)


def test_revert_requires_header(client):
    assert client.post("/api/review/revert", json={"path": TASK}).status_code == 403
