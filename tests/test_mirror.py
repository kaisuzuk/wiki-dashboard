import os
import time

from wikidash.wiki.mirror import mirror_once


def test_first_copy_and_skip_git(wiki, tmp_path):
    (wiki / ".git").mkdir()
    (wiki / ".git" / "HEAD").write_text("ref")
    dst = tmp_path / "onedrive"
    r = mirror_once(wiki, dst, last_sync=0)
    assert r.ok and "1_daily/2026-W49/2026-12-04.md" in r.copied
    assert "99_secrets/README.md" in r.copied  # Wiki 全体を写す
    assert not (dst / ".git").exists()
    assert mirror_once(wiki, dst, last_sync=time.time()).copied == []  # 2回目は差分なし


def test_changed_and_deleted_files(wiki, tmp_path):
    dst = tmp_path / "onedrive"
    mirror_once(wiki, dst, 0)
    synced = time.time() + 5
    f = wiki / "5_notes/設計メモ.md"
    f.write_text("更新\n", encoding="utf-8")
    os.utime(f, (synced + 10, synced + 10))
    (wiki / "3_tasks/帳票の改善.md").unlink()
    r = mirror_once(wiki, dst, synced)
    assert r.ok
    assert r.copied == ["5_notes/設計メモ.md"]
    assert r.deleted == ["3_tasks/帳票の改善.md"]
    assert (dst / "5_notes/設計メモ.md").read_text(encoding="utf-8") == "更新\n"


def test_edit_on_onedrive_side_is_a_conflict(wiki, tmp_path):
    dst = tmp_path / "onedrive"
    mirror_once(wiki, dst, 0)
    synced = time.time()
    g = dst / "5_notes/設計メモ.md"
    g.write_text("OneDrive 側で編集\n", encoding="utf-8")
    os.utime(g, (synced + 60, synced + 60))
    new = dst / "5_notes/OneDriveだけ.md"
    new.write_text("x", encoding="utf-8")
    os.utime(new, (synced + 60, synced + 60))
    (wiki / "5_notes/設計メモ.md").write_text("本体で編集\n", encoding="utf-8")
    os.utime(wiki / "5_notes/設計メモ.md", (synced + 30, synced + 30))
    r = mirror_once(wiki, dst, synced)
    assert sorted(r.conflicts) == ["5_notes/OneDriveだけ.md", "5_notes/設計メモ.md"]
    assert g.read_text(encoding="utf-8") == "OneDrive 側で編集\n"  # 何も上書きしない
