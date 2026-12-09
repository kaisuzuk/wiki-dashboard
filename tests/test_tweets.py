import datetime as dt

import pytest
from starlette.testclient import TestClient

from wikidash import tweets
from wikidash.app import create_app
from wikidash.config import Config

W = {"x-wikidash": "1"}

DAILY = """# {d}

## 予定

## 作業ログ

## つぶやき

- 10:15 検索APIはキャッシュも見直す → [検索APIの改修](../../3_tasks/検索APIの改修.md)
- 11:20 水曜10時にログの件で相談
- 9:05 眠い → 残す
- メモではない行

## 下書き（M365 Copilot日報）
"""


def test_parse_destinations():
    items = tweets.parse(DAILY.format(d="2026-12-07"), "1_daily/2026-W50/2026-12-07.md")
    assert [(i["time"], i["text"]) for i in items] == [("10:15", "検索APIはキャッシュも見直す"), ("11:20", "水曜10時にログの件で相談"), ("09:05", "眠い")]
    assert items[0]["to"] == {"title": "検索APIの改修", "path": "3_tasks/検索APIの改修.md"}
    assert items[1]["to"] is None
    assert items[2]["to"] == {"title": "残す", "path": None}
    assert items[1]["line"] == 10


def test_only_the_section_is_read():
    text = "# x\n\n## 作業ログ\n\n- 10:00 ちがう節\n"
    assert tweets.parse(text, "1_daily/a/2026-12-07.md") == []


@pytest.fixture
def client(wiki, tmp_path, monkeypatch):
    from wikidash.term.session import Session
    monkeypatch.setattr(Session, "available", lambda self: False)
    today = dt.date.today()
    old = today - dt.timedelta(days=30)
    for d in (today, old):
        y, w, _ = d.isocalendar()
        p = wiki / "1_daily" / f"{y}-W{w:02d}" / f"{d.isoformat()}.md"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(DAILY.format(d=d.isoformat()), encoding="utf-8")
    cfg = Config(wiki_root=wiki, port=8765)
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        yield c


def test_api_lists_recent_days(client):
    items = client.get("/api/tweets").json()["items"]
    assert len(items) == 3 and {i["date"] for i in items} == {dt.date.today().isoformat()}
    assert sum(1 for i in items if i["to"] is None) == 1


def test_sort_message_names_unsorted_only(client, monkeypatch):
    msg = tweets.sort_message([i for i in client.get("/api/tweets").json()["items"] if i["to"] is None])
    assert "水曜10時にログの件で相談" in msg and "キャッシュ" not in msg and " → 残す" in msg
    # 親の Claude が起動できないときは渡せなかったと返す
    r = client.post("/api/tweets/sort", headers=W)
    assert r.status_code == 200 and r.json() == {"delivered": False, "count": 1}


def test_ai_request(client):
    # 空の依頼は受け取らない。親の Claude が起動できないときは渡せなかったと返す
    assert client.post("/api/ai/request", headers=W, json={"text": "  "}).status_code == 400
    r = client.post("/api/ai/request", headers=W, json={"text": "今日の Daily を整えて"})
    assert r.status_code == 200 and r.json() == {"delivered": False}


def test_multiline_item():
    text = "## つぶやき\n\n- 10:00 一行目\n  二行目 → 残す\n- 10:05 次\n"
    items = tweets.parse(text, "1_daily/a/2026-12-07.md")
    assert items[0]["text"] == "一行目\n二行目" and items[0]["to"] == {"title": "残す", "path": None}
    assert (items[0]["line"], items[0]["end"]) == (3, 4)
    assert (items[1]["line"], items[1]["end"]) == (5, 5)


def test_sort_chosen_keys(client):
    items = client.get("/api/tweets").json()["items"]
    keys = [f"{i['path']}:{i['line']}" for i in items[:2]]
    r = client.post("/api/tweets/sort", headers=W, json={"keys": keys})
    assert r.json() == {"delivered": False, "count": 2}
    r = client.post("/api/tweets/sort", headers=W, json={"keys": []})
    assert r.status_code == 400
