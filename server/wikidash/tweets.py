"""つぶやき：Daily の「## つぶやき」に書く1行メモ（F-25）。

1件は `- HH:MM 内容`。複数行のときは2行目から2つ下げて続ける。Claude と整理したものは行末に ` → 行き先`（`[題名](相対パス)` か、残すだけなら `残す`）が付く。
行き先のないものを未整理として数える。書き込みは画面（web/src/tweets.ts）が行い、サーバーは読んで返すだけにする。
"""

from __future__ import annotations

import datetime as dt
import posixpath
import re
from pathlib import Path

from .wiki.store import WikiStore, nfc

HEADING = "## つぶやき"
DAYS = 14  # 画面に出す日数
ITEM = re.compile(r"^- (\d{1,2}:\d{2})\s+(.+?)\s*$")
MORE = re.compile(r"^\s{2,}(\S.*?)\s*$")
TO = re.compile(r"^(.*?)\s+→\s+(.+)$")
LINK = re.compile(r"^\[([^\]]+)\]\(<?([^)>]+)>?\)$")
DAILY_NAME = re.compile(r"^(\d{4}-\d{2}-\d{2})\.md$")


def parse(text: str, daily: str) -> list[dict]:
    """1つの Daily のつぶやき。行き先のリンクは Wiki からのパスにする。"""
    out: list[dict] = []
    section = False
    lines = text.split("\n")
    n = 0
    while n < len(lines):
        line = lines[n]
        n += 1
        if line.startswith("## "):
            section = line.strip() == HEADING
            continue
        if not section:
            continue
        m = ITEM.match(line)
        if not m:
            continue
        start = n
        body = [m.group(2)]
        while n < len(lines) and (more := MORE.match(lines[n])):
            body.append(more.group(1))
            n += 1
        to = None
        t = TO.match(body[-1])
        if t:
            body[-1], dest = t.group(1), t.group(2).strip()
            link = LINK.match(dest)
            if link:
                target = posixpath.normpath(posixpath.join(posixpath.dirname(daily), link.group(2).split("#")[0]))
                to = {"title": link.group(1), "path": None if target.startswith("..") else nfc(target)}
            else:
                to = {"title": dest, "path": None}
        out.append({"time": m.group(1).zfill(5), "text": "\n".join(body), "to": to, "line": start, "end": n})
    return out


def collect(store: WikiStore, today: dt.date, days: int = DAYS) -> list[dict]:
    """直近 days 日のつぶやきを古い順に。{date, path, time, text, to, line}"""
    since = (today - dt.timedelta(days=days - 1)).isoformat()
    base = store.root / "1_daily"
    found: list[tuple[str, str, Path]] = []
    if base.is_dir():
        for full in base.rglob("*.md"):
            m = DAILY_NAME.match(full.name)
            rel = nfc(full.relative_to(store.root).as_posix())
            if m and since <= m.group(1) <= today.isoformat() and store.is_visible(rel):
                found.append((m.group(1), rel, full))
    out: list[dict] = []
    for date, rel, full in sorted(found):
        try:
            text = full.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        out.extend({"date": date, "path": rel, **item} for item in parse(text, rel))
    return out


def sort_message(items: list[dict]) -> str:
    """親の Claude に、未整理のつぶやきを一緒に整理するよう頼む文。"""
    lines = [f"- {i['date']} {i['time']} {i['text'].replace(chr(10), chr(10) + '  ')}（{i['path']}:{i['line']}）" for i in items]
    return "\n".join([
        "次のつぶやき（Daily の「## つぶやき」の項目。2つ下げた行は前の項目の続き）を、私と対話しながら1件ずつ整理してください。",
        "",
        *lines,
        "",
        "進め方：",
        "- 1件ずつ、何にするかの案を出して私に聞く（既存のタスク・案件への追記、新しいタスク、予定、5_notes へのメモ、残すだけ）。似た既存のタスクや案件があれば先に挙げる。",
        "- 決まったら Wiki の Skill（edit-notes など）の書き方で反映し、そのつぶやきの最後の行の行末に ` → [行き先の題名](Daily からの相対パス)` を付ける。残すだけなら ` → 残す`。行の時刻と内容は変えない。",
        "- 「あとで」と言われたものは何も付けずに次へ進む。",
    ])
