import pytest
from starlette.testclient import TestClient

from wikidash.app import create_app
from wikidash.config import Config
from wikidash.fileops import FileOps, rewrite_links
from wikidash.wiki.store import PathError, WikiStore

W = {"x-wikidash": "1"}


@pytest.fixture
def client(wiki, tmp_path):
    cfg = Config(wiki_root=wiki, port=8765)
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        yield c


def test_rewrite_links_keeps_form():
    text = "\n".join([
        "[a](../3_tasks/旧.md#見出し) [b](<../3_tasks/旧.md>) [c](https://x/3_tasks/旧.md)",
        "```",
        "[d](../3_tasks/旧.md)",
        "```",
        "[e](../3_tasks/%E6%97%A7.md) [f](../3_tasks/別.md)",
    ])
    out, n = rewrite_links(text, "5_notes/n.md", "5_notes/n.md", "3_tasks/旧.md", "3_tasks/新 名前.md")
    lines = out.split("\n")
    assert n == 3
    assert lines[0] == "[a](../3_tasks/新%20名前.md#見出し) [b](<../3_tasks/新 名前.md>) [c](https://x/3_tasks/旧.md)"
    assert lines[2] == "[d](../3_tasks/旧.md)"
    assert lines[4].startswith("[e](../3_tasks/%E6%96%B0%20%E5%90%8D%E5%89%8D.md)") and lines[4].endswith("[f](../3_tasks/別.md)")


def test_move_note_rewrites_its_own_links():
    out, n = rewrite_links("[x](../a/b.md) [self](#top) [img](./p.png)", "5_notes/n.md", "5_notes/sub/n.md", "5_notes/n.md", "5_notes/sub/n.md")
    assert n == 2 and out == "[x](../../a/b.md) [self](#top) [img](../p.png)"


def test_rename_updates_links(wiki, tmp_path):
    ops = FileOps(WikiStore(wiki), tmp_path / "trash")
    path, edits = ops.rename("3_tasks/性能測定.md", "3_tasks/性能の測定.md")
    assert path == "3_tasks/性能の測定.md" and (wiki / path).is_file()
    changed = {e.path for e in edits}
    assert "1_daily/2026-W47/2026-11-20.md" in changed and "2_projects/サンプル案件A/README.md" in changed
    assert "[性能測定](../../3_tasks/性能の測定.md)" in (wiki / "1_daily/2026-W47/2026-11-20.md").read_text()
    # 戻すとリンクも戻る
    ops.rename(path, "3_tasks/性能測定.md")
    assert "[性能測定](../../3_tasks/性能測定.md)" in (wiki / "1_daily/2026-W47/2026-11-20.md").read_text()


def test_rename_folder_updates_links(wiki, tmp_path):
    ops = FileOps(WikiStore(wiki), tmp_path / "trash")
    ops.rename("2_projects/サンプル案件A", "2_projects/案件A")
    assert "(../2_projects/案件A/README.md)" in (wiki / "3_tasks/環境構築.md").read_text()
    # 中のノートの外へのリンクは同じ深さなので変わらない
    assert "(../../3_tasks/検索APIの改修.md)" in (wiki / "2_projects/案件A/README.md").read_text()


def test_bad_names(wiki, tmp_path):
    ops = FileOps(WikiStore(wiki, ("99_secrets",)), tmp_path / "trash")
    for bad in ["5_notes/a:b.md", "5_notes/.hidden.md", "99_secrets/x.md", "../x.md", "5_notes/x. ", ""]:
        with pytest.raises(PathError):
            ops.create(bad, "file")
    with pytest.raises(PathError):
        ops.rename("2_projects", "2_projects/中")


def test_api_create_rename_delete_restore(client, wiki):
    r = client.post("/api/files/create", json={"path": "5_notes/新しいメモ.md"}, headers=W)
    assert r.json() == {"path": "5_notes/新しいメモ.md"}
    assert (wiki / "5_notes/新しいメモ.md").read_text() == "# 新しいメモ\n"
    assert client.post("/api/files/create", json={"path": "5_notes/新しいメモ.md"}, headers=W).status_code == 409
    assert client.post("/api/files/create", json={"path": "5_notes/図", "kind": "dir"}, headers=W).status_code == 200
    assert (wiki / "5_notes/図").is_dir()

    r = client.post("/api/files/rename", json={"from": "5_notes/新しいメモ.md", "to": "5_notes/図/メモ.md"}, headers=W)
    assert r.json()["path"] == "5_notes/図/メモ.md"

    r = client.post("/api/files/delete", json={"path": "5_notes/図"}, headers=W)
    item = r.json()
    assert item["kind"] == "dir" and not (wiki / "5_notes/図").exists()
    assert client.post("/api/files/restore", json={"id": item["id"]}, headers=W).json() == {"path": "5_notes/図"}
    assert (wiki / "5_notes/図/メモ.md").is_file()
    assert client.post("/api/files/restore", json={"id": item["id"]}, headers=W).status_code == 404
    # 書き込みのヘッダーがなければ受け付けない
    assert client.post("/api/files/delete", json={"path": "5_notes/図"}).status_code == 403


def test_prune(wiki, tmp_path):
    ops = FileOps(WikiStore(wiki), tmp_path / "trash")
    item = ops.delete("5_notes/設計メモ.md")
    ops.prune(now=item["at"] + 31 * 86400)
    assert ops.items() == []
