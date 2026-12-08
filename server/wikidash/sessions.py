"""Wiki の外の AI の作業記録（session_log.py が書く1作業1ファイル）を、Daily の作業ログに取り込む。

書き終わったもの（応答の終わりから GAP 分たった・--done で終えた・STALE 分たっても終わりが来ない）だけを取り込む。
取り込んだファイルには `- 取り込み: <Daily のパス>` を書き、二度は取り込まない。
置き場所は WSL・Mac の session_log.py の場所と、Windows 側の session_log.ps1 の場所（%LOCALAPPDATA%\\wikidash\\sessions）。作業フォルダーが Wiki の中のものは取り込まない。
"""

from __future__ import annotations

import datetime as dt
import re
from pathlib import Path

from . import session_log as sl
from . import worklog

FRONT_END = re.compile(r"^## ")
REPO_FIELD = re.compile(r"^- リポジトリ[:：]\s*(.+)$")


WINDOWS_DIRS = "/mnt/c/Users/*/AppData/Local/wikidash/sessions"  # Windows 側の AI（session_log.ps1）の置き場所


def default_dirs() -> list[Path]:
    """WSL・Mac の置き場所と、WSL から見える Windows 側の置き場所。"""
    return [sl.root(), *sorted(Path("/").glob(WINDOWS_DIRS.lstrip("/")))]


def ready(s: dict, at: dt.datetime) -> bool:
    f = s["fields"]
    if f.get("取り込み"):
        return False
    if f.get("状態") == "終わり":
        return True
    end = sl.parse_time(f.get("終了"))
    if end is not None:
        return at - end >= dt.timedelta(minutes=sl.GAP)
    start = sl.parse_time(f.get("開始"))
    return start is not None and at - start >= dt.timedelta(minutes=sl.STALE)


def repo_projects(readmes: dict[str, str]) -> dict[str, str]:
    """案件の README の冒頭の `- リポジトリ: 名前, 名前` から、リポジトリ名 → 案件の README のパス。"""
    out: dict[str, str] = {}
    for path, text in readmes.items():
        for line in text.split("\n"):
            if FRONT_END.match(line):
                break
            m = REPO_FIELD.match(line)
            if m:
                for name in re.split(r"[,、，\s]+", m.group(1)):
                    if name:
                        out.setdefault(name.strip("`"), path)
    return out


def _hm(t: dt.datetime) -> str:
    return t.strftime("%H:%M")


def block(s: dict, daily: str, related: str | None) -> tuple[str, list[str]]:
    """(開始 HH:MM, 時間ブロックの行)"""
    f = s["fields"]
    start = sl.parse_time(f.get("開始"))
    end = sl.parse_time(f.get("終了"))
    repo = f.get("リポジトリ") or "作業"
    title = f"{repo}：{s['title']}" if s["title"] else repo
    if end is not None and end.date() != start.date():  # 日をまたいだら、その日の終わりまで
        end = start.replace(hour=23, minute=59)
    if end is not None and end <= start:  # 0分のブロックにしない
        end = start + dt.timedelta(minutes=1)
    head = f"### {_hm(start)}〜{_hm(end)} {title}" if end else f"### {_hm(start)}〜 {title}{worklog.UNKNOWN_END}"
    summary = " ".join(line.strip().lstrip("-・ ").strip() for line in s["summary"].split("\n") if line.strip())
    lefts = [line.strip().lstrip("-・ ").strip() for line in s["left"].split("\n") if line.strip()]
    lines = [head, "", f"- 関連: {worklog.related_link(daily, related) if related else 'なし'}",
             f"- 進捗: {summary or worklog.EMPTY}"]
    if len(lefts) > 1:
        lines += ["- 残課題:", *[f"  - {x}" for x in lefts]]
    else:
        lines.append(f"- 残課題: {lefts[0] if lefts else worklog.EMPTY}")
    return _hm(start), lines


def insert_block(text: str, start: str, lines: list[str]) -> str:
    """作業ログの中の、開始時刻の順の位置に時間ブロックを入れる（節がなければ作る）。"""
    rows = text.split("\n")
    sec = worklog._section(rows)
    if sec is None:
        at = next((i for i, l in enumerate(rows) if l.startswith("## 下書き")), -1)
        if at < 0:
            while rows and not rows[-1].strip():
                rows.pop()
            rows.append("")
            at = len(rows)
        rows[at:at] = [worklog.LOG_HEADING, ""]
        sec = (at, at + 2)
    pos = None
    for i in range(sec[0] + 1, sec[1]):
        m = worklog.HEADING.match(rows[i])
        if m and worklog._min(m.group(1)) > worklog._min(start):
            pos = i
            break
    if pos is None:  # 最後に
        pos = sec[1]
        while pos > sec[0] + 1 and not rows[pos - 1].strip():
            pos -= 1
        new = [*rows[:pos], "", *lines, ""]
        rest = rows[sec[1]:]
        out = [*new, *rest]
        if not rest and out[-1] != "":
            out.append("")
        return "\n".join(out)
    return "\n".join([*rows[:pos], *lines, "", *rows[pos:]])


def pending(base: Path, at: dt.datetime, days: int = 7) -> list[tuple[Path, dict]]:
    """取り込む作業記録（古い順）。"""
    out = []
    for p in reversed(sl.recent_files(base, days)):
        try:
            s = sl.read(p)
        except (OSError, UnicodeDecodeError):
            continue
        if sl.parse_time(s["fields"].get("開始")) is None:
            continue
        if ready(s, at):
            out.append((p, s))
    return out


def mark(path: Path, s: dict, value: str) -> None:
    s["fields"]["取り込み"] = value
    sl.write(path, s)
