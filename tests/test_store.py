import pytest

from wikidash.config import DEFAULT_EXCLUDES
from wikidash.wiki.store import Conflict, NotFound, PathError, WikiStore


@pytest.fixture
def store(wiki):
    return WikiStore(wiki, DEFAULT_EXCLUDES)


def test_list_root_excludes_hidden_folders(store):
    names = [e.name for e in store.list_dir("")]
    assert "0_inbox" not in names and "99_secrets" not in names
    assert names[:5] == ["1_daily", "2_projects", "3_tasks", "4_incidents", "5_notes"]


def test_list_subdir_dirs_first(store):
    entries = store.list_dir("1_daily")
    assert [e.kind for e in entries] == ["dir", "dir", "dir"]
    assert entries[0].path == "1_daily/2026-W47"


@pytest.mark.parametrize("bad", ["../x.md", "/etc/passwd", "99_secrets/README.md", "0_inbox/inbox.md", ".git/config"])
def test_rejects_paths_outside_or_excluded(store, bad):
    with pytest.raises(PathError):
        store.read(bad)


def test_read_missing(store):
    with pytest.raises(NotFound):
        store.read("5_notes/none.md")


def test_write_with_matching_hash(store):
    f = store.read("5_notes/設計メモ.md")
    out = store.write(f.path, f.text + "追記\n", f.hash)
    assert store.read(f.path).text.endswith("追記\n")
    assert out.hash != f.hash


def test_write_conflict_when_changed_elsewhere(store, wiki):
    f = store.read("5_notes/設計メモ.md")
    (wiki / "5_notes/設計メモ.md").write_text("AIが書き換えた\n", encoding="utf-8")
    with pytest.raises(Conflict) as e:
        store.write(f.path, "上書き\n", f.hash)
    assert e.value.current_hash is not None
    assert store.read(f.path).text == "AIが書き換えた\n"


def test_create_new_file(store):
    store.write("5_notes/新規.md", "# 新規\n", None)
    assert store.read("5_notes/新規.md").text == "# 新規\n"
    with pytest.raises(Conflict):
        store.write("5_notes/新規.md", "x", None)


def test_write_only_text_files(store):
    with pytest.raises(PathError):
        store.write("5_notes/a.exe", "x", None)
