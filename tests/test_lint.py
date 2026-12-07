from wikidash.lint import check

TASK = "# T\n\n- 状態: {st}\n- 期限: {due}\n- 次のアクション: 未確認\n{extra}\n## ゴール\n"


def rules(path, text, exists=None):
    return [(i.level, i.rule) for i in check(path, text, exists)]


def test_task_state_and_dates():
    assert rules("3_tasks/t.md", TASK.format(st="doing", due="2026-12-10（仮）", extra="")) == []
    assert rules("3_tasks/t.md", TASK.format(st="保留", due="なし（定常）", extra="")) == [("error", "状態")]
    assert rules("3_tasks/t.md", TASK.format(st="進行中", due="未確認", extra="")) == [("warn", "状態"), ("warn", "期限")]
    assert rules("3_tasks/t.md", TASK.format(st="done", due="未確認", extra="")) == []
    assert rules("3_tasks/t.md", TASK.format(st="waiting", due="来月", extra="")) == [("error", "期限"), ("warn", "確認日")]
    assert rules("3_tasks/_index.md", "x") == []


def test_daily_blocks():
    text = "\n".join([
        "# 2026-12-07", "## 予定", "- 09:00〜10:00 朝会", "- 午後 打合せ", "## 作業ログ",
        "### 10:00〜11:00 資料", "- 関連: なし", "- 進捗: a", "  - b", "  - c", "  - d", "- 残課題: なし",
        "### 11:00〜 調査", "- 関連: なし",
        "### 11時 調査2", "- 関連: なし", "- 進捗: 作業中", "- 残課題: 未記入",
        "### 13:00〜 最後", "- 関連: なし", "- 進捗: 作業中", "- 残課題: 未記入",
    ])
    assert rules("1_daily/2026-W50/2026-12-07.md", text) == [
        ("warn", "予定の形"), ("error", "作業ログの見出し"), ("warn", "進捗の行数"), ("warn", "作業ログの項目"), ("warn", "記録中"),
    ]


def test_links():
    text = "# N\n\n[ある](../3_tasks/a.md) [ない](../3_tasks/b.md#x) [外](https://example.com)\n"
    assert rules("5_notes/n.md", text, lambda p: p == "3_tasks/a.md") == [("warn", "リンク")]


def test_api_and_hook(tmp_path):
    from starlette.testclient import TestClient
    from wikidash.app import create_app
    from wikidash.config import Config

    wiki = tmp_path / "wiki"
    (wiki / "3_tasks").mkdir(parents=True)
    (wiki / "3_tasks" / "t.md").write_text(TASK.format(st="保留", due="2026-12-10", extra=""), encoding="utf-8")
    app = create_app(Config(wiki_root=wiki, port=8765), state_dir=tmp_path / "state")
    with TestClient(app, base_url="http://localhost:8765") as c:
        issues = c.get("/api/lint").json()["issues"]
        assert [(i["path"], i["rule"]) for i in issues] == [("3_tasks/t.md", "状態")]
        h = {"x-wikidash": "1"}
        assert c.post("/api/lint/hook", json={"file_path": str(wiki / "3_tasks" / "t.md")}, headers=h).json()["issues"]
        assert c.post("/api/lint/hook", json={"file_path": "3_tasks/t.md", "cwd": str(wiki)}, headers=h).json()["issues"]
        assert c.post("/api/lint/hook", json={"file_path": str(tmp_path / "x.md")}, headers=h).json()["issues"] == []
