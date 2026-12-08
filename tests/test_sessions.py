"""Wiki の外の AI の作業記録（session_log.py）と、Daily への取り込み（sessions.py）"""

import datetime as dt
import json
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from wikidash import session_log as sl
from wikidash import sessions as outside
from wikidash.app import create_app
from wikidash.config import Config


@pytest.fixture
def make(wiki, tmp_path, monkeypatch):
    from wikidash.term.session import Session
    monkeypatch.setattr(Session, "available", lambda self: False)
    return lambda: TestClient(create_app(Config(wiki_root=wiki, port=8765), state_dir=tmp_path / "state"), base_url="http://localhost:8765")


class Clock:
    def __init__(self, at: dt.datetime):
        self.at = at

    def __call__(self):
        return self.at


def hook(event, cwd, sid="abcdef123456", agent="claude"):
    sl.hook(agent, {"hook_event_name": event, "session_id": sid, "cwd": str(cwd)})


def files(d: Path) -> list[Path]:
    return sorted(d.rglob("*.md"))


def repo(tmp_path: Path) -> Path:
    r = tmp_path / "src" / "search-api"
    (r / ".git").mkdir(parents=True)
    (r / "app").mkdir()
    return r


def test_hook_writes_one_file_per_work(tmp_path, monkeypatch, sessions_dir):
    r = repo(tmp_path)
    today = dt.datetime.combine(dt.date.today(), dt.time(14, 5))
    clock = Clock(today)
    monkeypatch.setattr(sl, "now", clock)
    hook("UserPromptSubmit", r / "app")
    clock.at = today.replace(hour=14, minute=20)
    hook("Stop", r / "app")
    clock.at = today.replace(hour=14, minute=40)  # 30分以内の次の指示は同じ作業
    hook("UserPromptSubmit", r)
    clock.at = today.replace(hour=15, minute=10)
    hook("Stop", r)
    [f] = files(sessions_dir)
    assert f.name == "1405-search-api-abcdef12.md"
    s = sl.read(f)
    assert s["fields"]["開始"].endswith("14:05") and s["fields"]["終了"].endswith("15:10")
    assert s["fields"]["リポジトリ"] == "search-api" and s["fields"]["場所"] == str(r)
    # 30分以上あいた指示は別の作業
    clock.at = today.replace(hour=16, minute=0)
    hook("UserPromptSubmit", r)
    assert len(files(sessions_dir)) == 2
    # AI がスキルで作業名・進捗・残課題を書く
    clock.at = today.replace(hour=16, minute=5)
    monkeypatch.chdir(r)
    sl.main(["note", "--title", "検索の改修", "--summary", "検索の並び順を直した", "--left", "テストを足す\n速さを測る"])
    s = sl.read(files(sessions_dir)[-1])
    assert s["title"] == "検索の改修" and s["summary"] == "検索の並び順を直した" and not s["fields"].get("終了")


def test_note_without_hooks(tmp_path, monkeypatch, sessions_dir):
    r = repo(tmp_path)
    today = dt.datetime.combine(dt.date.today(), dt.time(9, 0))
    clock = Clock(today)
    monkeypatch.setattr(sl, "now", clock)
    monkeypatch.chdir(r)
    sl.main(["start", "--title", "設定の見直し", "--agent", "copilot-chat"])
    clock.at = today.replace(minute=45)
    sl.main(["note", "--summary", "設定を2か所直した", "--done"])
    [f] = files(sessions_dir)
    s = sl.read(f)
    assert s["title"] == "設定の見直し" and s["fields"]["状態"] == "終わり" and s["fields"]["終了"].endswith("09:45")
    assert outside.ready(s, today.replace(minute=46))


def test_ready():
    at = dt.datetime(2026, 12, 8, 12, 0)
    f = lambda **kw: {"fields": {"開始": "2026-12-08 10:00", **kw}}  # noqa: E731
    assert not outside.ready(f(終了="2026-12-08 11:40"), at)  # まだ続くかもしれない
    assert outside.ready(f(終了="2026-12-08 11:30"), at)
    assert not outside.ready(f(終了=""), at)  # 応答中
    assert outside.ready(f(終了=""), at + dt.timedelta(hours=3))  # 終わりが来ないまま
    assert not outside.ready(f(終了="2026-12-08 11:00", 取り込み="1_daily/x.md"), at)


def test_block_and_insert():
    s = {"title": "検索の改修", "summary": "- 並び順を直した\n- テストを通した", "left": "速さを測る",
         "fields": {"リポジトリ": "search-api", "開始": "2026-12-08 10:00", "終了": "2026-12-08 11:15"}}
    daily = "1_daily/2026-W50/2026-12-08.md"
    hm, lines = outside.block(s, daily, "2_projects/検索基盤/README.md")
    assert hm == "10:00" and lines == [
        "### 10:00〜11:15 search-api：検索の改修", "",
        "- 関連: [検索基盤](../../2_projects/検索基盤/README.md)",
        "- 進捗: 並び順を直した テストを通した", "- 残課題: 速さを測る"]
    text = ("# 2026-12-08\n\n## 予定\n\n## 作業ログ\n\n### 09:00〜09:30 朝\n\n- 関連: なし\n- 進捗: 済\n- 残課題: なし\n\n"
            "### 13:00〜14:00 午後\n\n- 関連: なし\n- 進捗: 済\n- 残課題: なし\n\n## 下書き（M365 Copilot日報）\n")
    out = outside.insert_block(text, hm, lines)
    assert out.index("09:00〜09:30 朝") < out.index("10:00〜11:15 search-api") < out.index("13:00〜14:00 午後")
    late = outside.insert_block(text, "15:00", ["### 15:00〜15:30 x", "", "- 関連: なし"])
    assert late.index("### 15:00〜15:30 x") < late.index("## 下書き")
    # 進捗・残課題がなく、終わりも分からないもの
    s2 = {"title": "", "summary": "", "left": "a\nb", "fields": {"リポジトリ": "r", "開始": "2026-12-08 10:00", "終了": ""}}
    assert outside.block(s2, daily, None)[1] == ["### 10:00〜 r（終了時刻未記録）", "", "- 関連: なし", "- 進捗: 未記入",
                                               "- 残課題:", "  - a", "  - b"]


def test_repo_projects():
    m = outside.repo_projects({"2_projects/検索基盤/README.md": "# 検索基盤\n\n- 状態: doing\n- リポジトリ: search-api, `search-web`\n\n## メモ\n- リポジトリ: x\n"})
    assert m == {"search-api": "2_projects/検索基盤/README.md", "search-web": "2_projects/検索基盤/README.md"}


def test_dashboard_imports(make, wiki, tmp_path, sessions_dir):
    from wikidash.app import daily_path
    r = repo(tmp_path)
    proj = wiki / "2_projects/検索基盤/README.md"
    proj.parent.mkdir(parents=True, exist_ok=True)
    proj.write_text("# 検索基盤\n\n- 状態: doing\n- リポジトリ: search-api\n", encoding="utf-8")
    day = dt.date.today()
    d = sessions_dir / day.isoformat()
    d.mkdir(parents=True)
    done = {"title": "検索の改修", "summary": "並び順を直した", "left": "なし",
            "fields": {"リポジトリ": "search-api", "場所": str(r), "AI": "claude", "セッション": "s",
                       "開始": f"{day} 00:01", "終了": f"{day} 00:02", "状態": "終わり"}}
    sl.write(d / "a.md", done)
    in_wiki = {**done, "fields": {**done["fields"], "場所": str(wiki)}}
    sl.write(d / "b.md", in_wiki)
    running = {**done, "fields": {**done["fields"], "開始": dt.datetime.now().strftime(sl.TIME_FMT), "終了": "", "状態": ""}}
    sl.write(d / "c.md", running)
    with make() as c:
        import time
        for _ in range(50):
            if sl.read(d / "a.md")["fields"].get("取り込み"):
                break
            time.sleep(0.05)
    rel = daily_path(day)
    text = (wiki / rel).read_text(encoding="utf-8")
    assert "### 00:01〜00:02 search-api：検索の改修\n\n- 関連: [検索基盤](../../2_projects/検索基盤/README.md)\n- 進捗: 並び順を直した" in text
    assert text.count("search-api：") == 1
    assert sl.read(d / "a.md")["fields"]["取り込み"] == rel
    assert sl.read(d / "b.md")["fields"]["取り込み"].startswith("なし")
    assert not sl.read(d / "c.md")["fields"].get("取り込み")


def test_install(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / ".claude").mkdir(parents=True)
    (home / ".claude/settings.json").write_text(json.dumps({"model": "x", "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "other"}]}]}}), encoding="utf-8")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("COPILOT_HOME", raising=False)
    assert sl.main(["install"]) == 0
    assert sl.main(["install"]) == 0  # 2回入れても重ならない
    data = json.loads((home / ".claude/settings.json").read_text(encoding="utf-8"))
    assert data["model"] == "x" and len(data["hooks"]["Stop"]) == 2 and len(data["hooks"]["UserPromptSubmit"]) == 1
    assert data["hooks"]["Stop"][1]["hooks"][0]["command"].endswith("session_log.py hook claude")
    assert "note --title" in (home / ".claude/skills/work-log/SKILL.md").read_text(encoding="utf-8")
    assert (home / ".copilot/skills/work-log/SKILL.md").is_file()


def test_copilot_events(tmp_path, monkeypatch, sessions_dir):
    r = repo(tmp_path)
    monkeypatch.setattr(sl, "now", Clock(dt.datetime.combine(dt.date.today(), dt.time(10, 0))))
    sl.hook("copilot", {"hookEventName": "userPromptSubmitted", "sessionId": "cp1", "cwd": str(r)})
    sl.hook("copilot", {"hookEventName": "agentStop", "sessionId": "cp1", "cwd": str(r)})
    [f] = files(sessions_dir)
    assert sl.read(f)["fields"]["終了"].endswith("10:00") and sl.read(f)["fields"]["AI"] == "copilot"


def test_install_windows(tmp_path, monkeypatch):
    home, win = tmp_path / "home", tmp_path / "mnt/c/Users/me"
    home.mkdir()
    win.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("COPILOT_HOME", raising=False)
    assert sl.main(["install", "--windows-home", str(win)]) == 0
    for h in (home / ".copilot", win / ".copilot"):
        data = json.loads((h / "hooks/wikidash-log.json").read_text(encoding="utf-8"))
        assert set(data["hooks"]) == {"userPromptSubmitted", "agentStop"}
        assert (h / "skills/work-log/SKILL.md").is_file()
    script = win / "AppData/Local/wikidash/session_log.ps1"
    assert script.read_bytes().startswith(b"\xef\xbb\xbf")
    hook = json.loads((win / ".copilot/hooks/wikidash-log.json").read_text(encoding="utf-8"))["hooks"]["agentStop"][0]
    assert "wsl" not in json.dumps(hook) and hook["powershell"].endswith("hook copilot") and "session_log.ps1" in hook["powershell"]
    skill = (win / ".copilot/skills/work-log/SKILL.md").read_text(encoding="utf-8")
    assert "note -Title" in skill and "-Done" in skill
    assert sl.windows_path(Path("/mnt/c/Users/me/AppData/Local/wikidash/session_log.ps1")) == "C:\\Users\\me\\AppData\\Local\\wikidash\\session_log.ps1"


def test_reads_windows_dir(make, wiki, tmp_path):
    """Windows 側（session_log.ps1）の置き場所も取り込む"""
    from wikidash.app import daily_path
    win = tmp_path / "win-sessions"
    day = dt.date.today()
    s = {"title": "画面の修正", "summary": "直した", "left": "なし",
         "fields": {"リポジトリ": "app", "場所": "C:\\src\\app", "AI": "copilot", "セッション": "w",
                    "開始": f"{day} 00:01", "終了": f"{day} 00:05", "状態": "終わり"}}
    sl.write(win / day.isoformat() / "a.md", s)
    import time
    cfg = Config(wiki_root=wiki, port=8765, sessions_dirs=(win,))
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765"):
        for _ in range(50):
            if sl.read(win / day.isoformat() / "a.md")["fields"].get("取り込み"):
                break
            time.sleep(0.05)
    assert "### 00:01〜00:05 app：画面の修正" in (wiki / daily_path(day)).read_text(encoding="utf-8")
