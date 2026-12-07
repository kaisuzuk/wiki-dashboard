"""Daily の「## 作業ログ」の時間ブロックを始める・終える（画面の web/src/worklog.ts と同じ書き方）。

子セッションを作ったとき・閉じたときに、ブラウザを開いていなくてもサーバーが作業記録を書くために使う。
記録中は `- 進捗: 作業中`、進捗を入れずに終えたら `未記入`。見出しに「（終了時刻未記録）」があるものは記録中とは読まない。
"""

from __future__ import annotations

import re
from pathlib import PurePosixPath

LOG_HEADING = "## 作業ログ"
EMPTY = "未記入"
WORKING = "作業中"
UNKNOWN_END = "（終了時刻未記録）"
PAUSED = "（中断）"
HEADING = re.compile(r"^### (\d{1,2}:\d{2})\s*[〜～~\-–]\s*(\d{1,2}:\d{2})?((?:\s*（終了時刻未記録）)?)\s+(.+?)\s*$")
FIELD = re.compile(r"^- (種別|関連|進捗|残課題):\s*(.*)$")


def _min(t: str) -> int:
    h, m = t.split(":")
    return int(h) * 60 + int(m)


def base_title(title: str) -> str:
    return re.sub(r"\s*（中断）$", "", title)


def _section(lines: list[str]) -> tuple[int, int] | None:
    start = next((i for i, l in enumerate(lines) if l.strip() == LOG_HEADING), -1)
    if start < 0:
        return None
    end = start + 1
    while end < len(lines) and not lines[end].startswith("## "):
        end += 1
    return start, end


def running(text: str) -> tuple[int, int, str, str] | None:
    """記録中（終了時刻のない）いちばん後ろのブロック：(見出しの行, ブロックの終わり, 開始, 作業名)"""
    lines = text.split("\n")
    sec = _section(lines)
    if sec is None:
        return None
    found = None
    i = sec[0] + 1
    while i < sec[1]:
        m = HEADING.match(lines[i])
        if not m:
            i += 1
            continue
        j = i + 1
        while j < sec[1] and not re.match(r"^#{1,3} ", lines[j]):
            j += 1
        if m.group(2) is None and not m.group(3) and not m.group(4).endswith(UNKNOWN_END):
            found = (i, j, m.group(1), m.group(4))
        i = j
    return found


def stop_entry(text: str, time: str, pause: bool = False, title: str | None = None) -> str:
    """記録中の作業を終える。title を渡したときは、その作業が記録中のときだけ終える。"""
    cur = running(text)
    if cur is None:
        return text
    line, end, start, name = cur
    if title is not None and base_title(name) != base_title(" ".join(title.split())):
        return text
    lines = text.split("\n")
    if pause and not name.endswith(PAUSED):
        name += PAUSED
    if _min(time) <= _min(start):  # 0分のブロックにしない
        time = f"{(_min(start) + 1) // 60:02d}:{(_min(start) + 1) % 60:02d}"
    lines[line] = f"### {start}〜{time} {name}"
    for k in range(line + 1, end):  # 進捗を入れずに終えたら「未記入」
        f = FIELD.match(lines[k])
        if f and f.group(1) == "進捗" and f.group(2).strip() == WORKING:
            lines[k] = f"- 進捗: {EMPTY}"
    return "\n".join(lines)


def start_entry(text: str, time: str, title: str, related: str | None) -> str:
    """新しい作業を始める。記録中の作業があれば、同じ時刻で終えてから始める。"""
    title = " ".join(title.split())
    if not title:
        raise ValueError("empty_title")
    lines = stop_entry(text, time).split("\n")
    sec = _section(lines)
    if sec is None:
        at = next((i for i, l in enumerate(lines) if l.startswith("## 下書き")), -1)
        if at < 0:
            while lines and not lines[-1].strip():
                lines.pop()
            lines.append("")
            at = len(lines)
        lines[at:at] = [LOG_HEADING, ""]
        sec = (at, at + 2)
    end = sec[1]
    while end > sec[0] + 1 and not lines[end - 1].strip():
        end -= 1
    block = ["", f"### {time}〜 {title}", "", f"- 関連: {related or 'なし'}", f"- 進捗: {WORKING}", f"- 残課題: {EMPTY}", ""]
    rest = lines[sec[1]:]
    out = [*lines[:end], *block, *rest]
    if not rest and out[-1] != "":
        out.append("")
    return "\n".join(out)


def related_link(from_path: str, target: str) -> str:
    """Daily から見た相対リンク。README.md は案件のフォルダー名で表す。"""
    src = PurePosixPath(from_path).parent.parts
    dst = PurePosixPath(target).parts
    i = 0
    while i < len(src) and i < len(dst) - 1 and src[i] == dst[i]:
        i += 1
    rel = "/".join([*[".."] * (len(src) - i), *dst[i:]])
    name = dst[-2] if dst[-1].lower() == "readme.md" and len(dst) > 1 else re.sub(r"\.md$", "", dst[-1], flags=re.I)
    href = f"<{rel}>" if re.search(r"[\s()]", rel) else rel
    return f"[{name}]({href})"
