"""ダッシュボードの外で AI と行う作業を、共通の場所に1作業1ファイルで書く（ユーザー共通のフックとスキルから呼ぶ）。

標準ライブラリだけで動かす。ダッシュボードが止まっていても書ける。ダッシュボードは書き終わったファイルを Daily の作業ログに取り込む（sessions.py）。

    python session_log.py hook [claude|copilot]
        Claude Code・Copilot（CLI・VSCode）のフック（UserPromptSubmit・Stop、Copilot は userPromptSubmitted・agentStop）。フックの JSON を標準入力で受け取る。
        最初の指示で作業のファイルを作り、応答の終わりごとに終了時刻を書く。前の応答の終わりから GAP 分あいた指示は別の作業にする。
    python session_log.py note --title <作業名> [--summary <進捗>|-] [--left <残課題>] [--related <Wiki のパス>] [--done]
        AI がスキルに従って、作業名と、何をしたか（進捗）・残っていること（残課題）を書く。--done で作業を終える。
    python session_log.py start [--title <作業名>]
        フックのない AI が作業の始まりを書く。終わりは note --done。
    python session_log.py install [--windows]
        Claude Code のユーザー設定（~/.claude/settings.json）と Copilot のユーザーのフック（~/.copilot/hooks/wikidash-log.json）を入れ、
        スキル work-log を ~/.claude/skills と ~/.copilot/skills に置く。--windows で Windows 側の VSCode の Copilot にも入れる（PowerShell 版 session_log.ps1 を %LOCALAPPDATA%\\wikidash に置き、
        記録は %LOCALAPPDATA%\\wikidash\\sessions に書く。ダッシュボードはそこも読む）。

置き場所は環境変数 WIKIDASH_SESSIONS、なければ ~/.local/state/wikidash/sessions。
ファイルは <置き場所>/YYYY-MM-DD/HHMM-<リポジトリ>-<セッション>.md。冒頭の箇条書き（`- 項目: 値`）と「## 進捗」「## 残課題」。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

GAP = 30  # 分。前の応答の終わりからこれだけあいた指示は、別の作業として新しいファイルにする
STALE = 4 * 60  # 分。応答の終わりが来ないまま（Ctrl+C など）これだけたったものは、終了時刻が分からないまま終える
FIELDS = ("リポジトリ", "場所", "AI", "セッション", "開始", "終了", "関連", "状態", "取り込み")
TIME_FMT = "%Y-%m-%d %H:%M"
SKILL_NAME = "work-log"
# フックの名前（Claude Code の形と、Copilot（CLI・VSCode）の形）
EVENTS = {"UserPromptSubmit": "UserPromptSubmit", "userPromptSubmitted": "UserPromptSubmit",
          "Stop": "Stop", "agentStop": "Stop"}
COPILOT_EVENTS = ("userPromptSubmitted", "agentStop")


def root() -> Path:
    return Path(os.environ.get("WIKIDASH_SESSIONS") or "~/.local/state/wikidash/sessions").expanduser()


def now() -> dt.datetime:
    return dt.datetime.now().replace(second=0, microsecond=0)


def repo_of(cwd: str | Path) -> Path:
    """作業フォルダーのリポジトリ（.git のあるフォルダー）。なければ作業フォルダーそのもの。"""
    p = Path(cwd).resolve()
    for d in (p, *p.parents):
        if (d / ".git").exists():
            return d
    return p


def slug(text: str) -> str:
    return re.sub(r"[^\w.-]+", "_", text).strip("_")[:40] or "x"


# --- ファイルの読み書き ---

def parse(text: str) -> dict:
    """{title, fields, summary, left}"""
    out: dict = {"title": "", "fields": {}, "summary": "", "left": ""}
    sec = None
    buf: dict[str, list[str]] = {"進捗": [], "残課題": []}
    for line in text.split("\n"):
        if line.startswith("# ") and not out["title"] and sec is None:
            out["title"] = line[2:].strip()
            continue
        if line.startswith("## "):
            sec = line[3:].strip()
            continue
        if sec is None:
            m = re.match(r"^- ([^:：]+)[:：]\s*(.*)$", line)
            if m:
                out["fields"][m.group(1).strip()] = m.group(2).strip()
        elif sec in buf:
            buf[sec].append(line)
    out["summary"] = "\n".join(buf["進捗"]).strip()
    out["left"] = "\n".join(buf["残課題"]).strip()
    return out


def render(s: dict) -> str:
    lines = [f"# {s['title']}", ""]
    lines += [f"- {k}: {s['fields'][k]}" for k in FIELDS if s["fields"].get(k)]
    lines += ["", "## 進捗", "", s["summary"].strip(), "", "## 残課題", "", s["left"].strip(), ""]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines))


def read(path: Path) -> dict:
    return parse(path.read_text(encoding="utf-8"))


def write(path: Path, s: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(render(s), encoding="utf-8")
    os.replace(tmp, path)


def parse_time(value: str | None) -> dt.datetime | None:
    try:
        return dt.datetime.strptime(value or "", TIME_FMT)
    except ValueError:
        return None


def recent_files(base: Path, days: int = 2) -> list[Path]:
    """今日と前の日（days 日分）のファイル。新しい順。"""
    out: list[Path] = []
    today = dt.date.today()
    for k in range(days):
        d = base / (today - dt.timedelta(days=k)).isoformat()
        if d.is_dir():
            out += [p for p in d.glob("*.md")]
    return sorted(out, key=lambda p: (p.parent.name, p.name), reverse=True)


def new_file(base: Path, at: dt.datetime, repo: Path, agent: str, session: str, title: str = "") -> tuple[Path, dict]:
    name = f"{at:%H%M}-{slug(repo.name)}-{slug(session)[:8]}"
    path = base / at.date().isoformat() / f"{name}.md"
    n = 2
    while path.exists():
        path = path.with_name(f"{name}-{n}.md")
        n += 1
    s = {"title": title, "summary": "", "left": "",
         "fields": {"リポジトリ": repo.name, "場所": str(repo), "AI": agent, "セッション": session, "開始": at.strftime(TIME_FMT)}}
    return path, s


def open_for(base: Path, at: dt.datetime, *, session: str | None = None, repo: Path | None = None) -> tuple[Path, dict] | None:
    """続けて書く作業のファイル：同じセッション（なければ同じリポジトリ）の、まだ取り込まれていない最後のもの。

    前の応答の終わりから GAP 分以上あいたもの、日付が変わったもの、終えたものは続けない。
    """
    for p in recent_files(base):
        try:
            s = read(p)
        except OSError:
            continue
        f = s["fields"]
        if session is not None and f.get("セッション") != session:
            continue
        if session is None and repo is not None and f.get("場所") != str(repo):
            continue
        if f.get("取り込み") or f.get("状態") == "終わり":
            return None
        start = parse_time(f.get("開始"))
        end = parse_time(f.get("終了"))
        if start is None or start.date() != at.date():
            return None
        if end is not None and at - end >= dt.timedelta(minutes=GAP):
            return None
        return p, s
    return None


# --- コマンド ---

def hook(agent: str, data: dict) -> None:
    event = EVENTS.get(str(data.get("hook_event_name") or data.get("hookEventName") or ""), "")
    session = str(data.get("session_id") or data.get("sessionId") or "")
    cwd = data.get("cwd") or os.getcwd()
    base, at, repo = root(), now(), repo_of(cwd)
    session = session or f"{agent}-{slug(repo.name)}"  # セッションの id が来ないときはリポジトリごとに1つ
    cur = open_for(base, at, session=session)
    if event == "UserPromptSubmit":
        if cur is None:
            path, s = new_file(base, at, repo, agent, session)
        else:
            path, s = cur
        s["fields"]["終了"] = ""  # 応答中
        write(path, s)
    elif event == "Stop" and cur is not None:
        path, s = cur
        s["fields"]["終了"] = at.strftime(TIME_FMT)
        write(path, s)


def note(a: argparse.Namespace) -> int:
    base, at, repo = root(), now(), repo_of(a.cwd or os.getcwd())
    cur = open_for(base, at, repo=repo)
    if cur is None:
        path, s = new_file(base, at, repo, a.agent or "ai", f"manual-{at:%H%M}")
        s["fields"]["終了"] = ""
    else:
        path, s = cur
    if a.title:
        s["title"] = " ".join(a.title.split())
    summary = sys.stdin.read() if a.summary == "-" else a.summary
    if summary is not None:
        s["summary"] = summary.strip()
    if a.left is not None:
        s["left"] = a.left.strip()
    if a.related:
        s["fields"]["関連"] = a.related.strip()
    if getattr(a, "done", False):
        s["fields"]["終了"] = at.strftime(TIME_FMT)
        s["fields"]["状態"] = "終わり"
    write(path, s)
    print(f"作業の記録を書きました：{path}")
    return 0


def start(a: argparse.Namespace) -> int:
    base, at, repo = root(), now(), repo_of(a.cwd or os.getcwd())
    path, s = new_file(base, at, repo, a.agent or "ai", f"manual-{at:%H%M}", a.title or "")
    s["fields"]["終了"] = ""
    write(path, s)
    print(f"作業の記録を始めました：{path}。終えたら note --done で知らせてください。")
    return 0


def skill_text(command: str, windows: bool = False) -> str:
    """スキル work-log。windows のときは PowerShell の書き方（-Title など）。"""
    opt = (lambda name: f"-{name.capitalize()}") if windows else (lambda name: f"--{name}")
    shell = "powershell" if windows else "bash"
    return f"""---
name: {SKILL_NAME}
description: リポジトリなど Wiki の外で行った作業を、Wiki ダッシュボードの作業記録に残す。作業のまとまりが終わって結果を伝える前と、作業の終わり（「今日はここまで」「終わり」など）に使う。
---

# 作業の記録（Wiki ダッシュボード）

開始と終了の時刻はフックが自動で書く。あなたは作業名と、何をしたかを書く。ダッシュボードがそれを Wiki の Daily の作業ログに取り込む。

## 書くとき

- 作業のまとまりが終わって、結果をユーザーに伝える前に1回書く。前に書いた内容は、そのたびに今の状態で書き直す。
- ユーザーが作業の終わりを告げたら `{opt("done")}` を付けて書く。
- 作業フォルダー（リポジトリ）で実行する。

```{shell}
{command} note {opt("title")} "<作業名>" {opt("summary")} "<進捗>" {opt("left")} "<残課題>"
```

- 作業名：何の作業かを短く（例：検索APIの改修）。リポジトリ名は付けない（ダッシュボードが付ける）。
- 進捗：この作業でどこまで進めたかを1〜3行。調べた経過やコマンドの出力は書かない。
- 残課題：残っている作業・確認事項。なければ「なし」。
- 関連する Wiki のタスクのパスが分かっていれば `{opt("related")} 3_tasks/<名前>.md` を付ける。
- 認証情報・トークン・個人名は書かない。人は役割名にする。

## フックがない AI のとき

開始・終了の時刻をフックで書けない AI のときは、作業を始めるときに `{command} start {opt("title")} "<作業名>"` を実行し、終えるときに `{opt("done")}` を付けて note を書く。
"""


def windows_home() -> Path | None:
    """WSL から見た Windows のユーザーフォルダー（/mnt/c/Users/…）。"""
    try:
        out = subprocess.run(["cmd.exe", "/c", "echo %USERPROFILE%"], capture_output=True, text=True, timeout=10, cwd="/mnt/c").stdout.strip()
        return Path(subprocess.run(["wslpath", "-u", out], capture_output=True, text=True, timeout=10).stdout.strip()) if out else None
    except (OSError, subprocess.SubprocessError):
        return None


def windows_path(p: Path) -> str:
    """/mnt/c/Users/… → C:\\Users\\…"""
    parts = p.parts
    return f"{parts[2].upper()}:\\" + "\\".join(parts[3:]) if len(parts) > 3 and parts[1] == "mnt" else str(p)


def ps_command(script: str) -> str:
    """Windows の PowerShell で session_log.ps1 を呼ぶコマンド（実行ポリシーに左右されないよう、スクリプトの本文から呼ぶ）。"""
    return f"& ([scriptblock]::Create([IO.File]::ReadAllText('{script}', [Text.Encoding]::UTF8)))"


def copilot_hooks_file(home: Path, command: str, key: str = "command") -> Path:
    """Copilot（CLI・VSCode）のユーザーのフック：<home>/.copilot/hooks/wikidash-log.json"""
    entry = [{"type": "command", key: command, "timeoutSec": 10}]
    path = home / "hooks" / "wikidash-log.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 1, "hooks": {e: entry for e in COPILOT_EVENTS}}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def put_skill(home: Path, command: str, windows: bool = False) -> Path:
    path = home / "skills" / SKILL_NAME / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(skill_text(command, windows), encoding="utf-8")
    return path


def install(a: argparse.Namespace) -> int:
    me = Path(__file__).resolve()
    command = f"python3 {shlex.quote(str(me))}"
    # Claude Code のフック（ほかの設定は残して足す）
    settings = Path("~/.claude/settings.json").expanduser()
    data = json.loads(settings.read_text(encoding="utf-8")) if settings.is_file() else {}
    hooks = data.setdefault("hooks", {})
    cmd = f"{command} hook claude"
    for event in ("UserPromptSubmit", "Stop"):
        entries = hooks.setdefault(event, [])
        entries[:] = [e for e in entries if not any("session_log.py" in str(h.get("command", "")) for h in e.get("hooks", []))]
        entries.append({"hooks": [{"type": "command", "command": cmd, "timeout": 10}]})
    settings.parent.mkdir(parents=True, exist_ok=True)
    settings.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Claude Code のフックを足しました：{settings}")
    print(f"スキルを置きました：{put_skill(Path('~/.claude').expanduser(), command)}")
    # Copilot（CLI と、WSL につないだ VSCode）
    copilot = Path(os.environ.get("COPILOT_HOME", "~/.copilot")).expanduser()
    print(f"Copilot のフックを置きました：{copilot_hooks_file(copilot, f'{command} hook copilot')}")
    print(f"スキルを置きました：{put_skill(copilot, command)}")
    # Windows 側で動く VSCode の Copilot（PowerShell 版を Windows に置き、Windows の置き場所に書く）
    if a.windows or a.windows_home:
        home = Path(a.windows_home) if a.windows_home else windows_home()
        if home is None or not home.is_dir():
            print("Windows のユーザーフォルダーが見つかりません（--windows-home で指定する）", file=sys.stderr)
            return 1
        script = home / "AppData/Local/wikidash/session_log.ps1"
        script.parent.mkdir(parents=True, exist_ok=True)
        script.write_text(me.with_suffix(".ps1").read_text(encoding="utf-8"), encoding="utf-8-sig")  # Windows PowerShell 5.1 は BOM で UTF-8 と読む
        win = ps_command(windows_path(script))
        print(f"Windows 版のスクリプトを置きました：{script}")
        print(f"Windows の Copilot のフックを置きました：{copilot_hooks_file(home / '.copilot', f'{win} hook copilot', 'powershell')}")
        print(f"スキルを置きました：{put_skill(home / '.copilot', win, windows=True)}")
        print(f"Windows の作業の記録の置き場所：{script.parent / 'sessions'}（ダッシュボードが読む）")
    print(f"作業の記録の置き場所：{root()}")
    return 0


def main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="session_log", description="Wiki の外の AI の作業を共通の場所に記録する")
    sub = p.add_subparsers(dest="cmd", required=True)
    h = sub.add_parser("hook")
    h.add_argument("agent", nargs="?", default="claude")
    n = sub.add_parser("note", help="作業名・進捗・残課題を書く")
    n.add_argument("--title")
    n.add_argument("--summary", help="進捗。- なら標準入力")
    n.add_argument("--left", help="残課題")
    n.add_argument("--related", help="Wiki のタスクのパス（例：3_tasks/検索APIの改修.md）")
    n.add_argument("--done", action="store_true", help="作業を終える")
    s = sub.add_parser("start", help="フックのない AI が作業の始まりを書く")
    s.add_argument("--title")
    for x in (n, s):
        x.add_argument("--cwd")
        x.add_argument("--agent")
    i = sub.add_parser("install", help="Claude Code・Copilot のフックとスキルを入れる")
    i.add_argument("--windows", action="store_true", help="Windows 側の VSCode の Copilot にも入れる（PowerShell 版を Windows に置く。WSL で実行する）")
    i.add_argument("--windows-home", help="Windows のユーザーフォルダー（WSL から見たパス。--windows で見つからないとき）")
    a = p.parse_args(argv)
    if a.cmd == "hook":
        try:  # AI の邪魔をしないよう、失敗しても何も出さない
            hook(a.agent, json.loads(sys.stdin.read() or "{}"))
        except Exception:
            pass
        return 0
    return {"note": note, "start": start, "install": install}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
