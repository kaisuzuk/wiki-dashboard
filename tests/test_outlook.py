import datetime as dt

import pytest
from starlette.testclient import TestClient

from wikidash.app import create_app, daily_path
from wikidash.config import Config
from wikidash.outlook import Event, Expired, merge_plan, parse_events

W = {"x-wikidash": "1"}

DAILY = """# 2026-12-04

## 予定

- 15:00〜16:00 要件レビュー
- 09:00〜09:30 古い会議 （Outlook）
- 買い物メモ

## 作業ログ

### 09:00〜09:30 定例会議
"""


def test_merge_replaces_only_outlook_lines():
    out = merge_plan(DAILY, [Event("09:00", "09:30", "定例会議"), Event("13:00", "14:00", "設計相談", "https://teams.example/x")])
    plan = out.split("## 作業ログ")[0]
    assert plan == (
        "# 2026-12-04\n\n## 予定\n\n- 買い物メモ\n\n"
        "- 09:00〜09:30 定例会議 （Outlook）\n- 13:00〜14:00 設計相談 （Outlook）\n- 15:00〜16:00 要件レビュー\n\n"
    )
    assert "古い会議" not in out and "teams" not in out
    assert out.endswith("## 作業ログ\n\n### 09:00〜09:30 定例会議\n")
    assert merge_plan(out, [Event("09:00", "09:30", "定例会議"), Event("13:00", "14:00", "設計相談")]) == out


def test_merge_creates_section():
    out = merge_plan("# d\n\n## 作業ログ\n", [Event("10:00", "11:00", "A")])
    assert out == "# d\n\n## 予定\n\n- 10:00〜11:00 A （Outlook）\n\n## 作業ログ\n"


def test_parse_events_local_time_and_skips():
    tz = dt.datetime.now().astimezone().tzinfo
    day = dt.date(2026, 12, 4)
    start = dt.datetime(2026, 12, 4, 10, 0, tzinfo=tz).astimezone(dt.timezone.utc)
    end = start + dt.timedelta(minutes=45)
    f = lambda d: {"dateTime": d.strftime("%Y-%m-%dT%H:%M:%S.0000000"), "timeZone": "UTC"}
    payload = {"value": [
        {"subject": "設計\n相談", "start": f(start), "end": f(end), "onlineMeeting": {"joinUrl": "https://teams.example/j"}},
        {"subject": "休み", "isAllDay": True, "start": f(start), "end": f(end)},
        {"subject": "中止", "isCancelled": True, "start": f(start), "end": f(end)},
    ]}
    assert parse_events(payload, day) == [Event("10:00", "10:45", "設計 相談", "https://teams.example/j")]


@pytest.fixture
def make_client(wiki, tmp_path):
    def make(fetch):
        cfg = Config(wiki_root=wiki, port=8765)
        return TestClient(create_app(cfg, state_dir=tmp_path / "state", outlook_fetch=fetch), base_url="http://localhost:8765")
    return make


def test_token_flow_writes_today(make_client, wiki, tmp_path):
    seen = []

    async def fetch(token, day):
        seen.append(token)
        if token == "old":
            raise Expired()
        return [Event("13:00", "14:00", "設計相談", "https://teams.example/j")]

    with make_client(fetch) as c:
        assert c.get("/api/outlook").json()["connected"] is False
        assert c.put("/api/outlook/token", json={"token": "Bearer abc"}).status_code == 403  # ヘッダーなし
        r = c.put("/api/outlook/token", json={"token": "Bearer abc"}, headers=W).json()
        assert seen == ["abc"] and r["connected"] and r["events"][0]["teams"] == "https://teams.example/j"
        text = (wiki / daily_path(dt.date.today())).read_text(encoding="utf-8")
        assert "- 13:00〜14:00 設計相談 （Outlook）" in text and "teams" not in text

        r = c.put("/api/outlook/token", json={"token": "old"}, headers=W).json()
        assert r["expired"] and not r["connected"] and r["events"][0]["title"] == "設計相談"  # 最後に取れた予定を残す

        r = c.delete("/api/outlook/token", headers=W).json()
        assert not r["connected"]
    # トークンはどこにも書かない
    for p in list(tmp_path.rglob("*")):
        if p.is_file():
            assert b"abc" not in p.read_bytes() or p.suffix == ".png"
