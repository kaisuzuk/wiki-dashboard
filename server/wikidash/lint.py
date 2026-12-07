"""Wiki のノートの形式の検査。

規則の正本は Wiki の Skill（.github/skills/ の edit-notes・work-session）と運用ルール。ここではそのうち機械で調べられる形だけを見る。
- error：ダッシュボードが読めない（状態の値、日付の形、作業ログの見出しの形）
- warn ：目安から外れる（項目の書き忘れ、期限が未確認、進捗の行数、リンク先がない）
"""

from __future__ import annotations

import datetime as dt
import os
import posixpath
import re
import urllib.parse
from dataclasses import asdict, dataclass
from typing import Callable

from .wiki.store import WikiStore, nfc

FIELD = re.compile(r"^[-*]\s+([^:：\s][^:：]*?)\s*[:：]\s*(.*)$")
ALIAS = {"ステータス": "状態", "期日": "期限", "締切": "期限", "締め切り": "期限", "プロジェクト": "案件", "次回確認日": "確認日"}
STATES = ("planned", "doing", "waiting", "done", "dropped")
READABLE = {"未着手": "planned", "予定": "planned", "todo": "planned", "active": "doing", "進行中": "doing", "作業中": "doing",
            "対応中": "doing", "待ち": "waiting", "完了": "done", "中止": "dropped"}
INCIDENT_STATES = ("opened", "mitigated", "waiting_external", "closed")
DATE = re.compile(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}")
NONE = re.compile(r"^なし(\s*[（(].*[)）])?$")
DAILY = re.compile(r"^1_daily/.*?(\d{4}-\d{2}-\d{2})\.md$")
TIME = r"([01]?\d|2[0-3]):[0-5]\d"
BLOCK = re.compile(rf"^###\s+{TIME}〜(?:{TIME})?\s*\S")
PLAN = re.compile(rf"^[-*]\s+{TIME}(〜{TIME})?\s+\S")
LINK = re.compile(r"\[[^\]]*\]\(\s*<?([^)>\s]+)>?\s*\)")
README_LINES = 60
DAILY_DAYS = 7


@dataclass
class Issue:
    path: str
    line: int  # 1 始まり
    rule: str
    level: str  # error | warn
    message: str

    def as_dict(self) -> dict:
        return asdict(self)


def _meta(lines: list[str]) -> tuple[dict[str, tuple[int, str]], int]:
    """冒頭（最初の `## ` より前）の `- 項目: 値` と、冒頭の終わりの行。"""
    out: dict[str, tuple[int, str]] = {}
    end = len(lines)
    for n, line in enumerate(lines):
        if line.startswith("## "):
            end = n
            break
        m = FIELD.match(line.strip())
        if m:
            key = ALIAS.get(m.group(1), m.group(1))
            out.setdefault(key, (n + 1, m.group(2).strip()))
    return out, end


def _date_ok(v: str) -> bool:
    return bool(DATE.match(v)) or bool(NONE.match(v))


def kind_of(path: str) -> str | None:
    if path.rsplit("/", 1)[-1].startswith("_") or not path.lower().endswith(".md"):
        return None
    if path.startswith("3_tasks/"):
        return "task"
    if path.startswith("2_projects/"):
        depth = path.count("/")
        if depth == 1 or (depth == 2 and path.lower().endswith("/readme.md")):
            return "project"
        return "note"
    if path.startswith("4_incidents/"):
        return "incident"
    if DAILY.match(path):
        return "daily"
    if path.startswith("5_notes/"):
        return "note"
    return None


def check(path: str, text: str, exists: Callable[[str], bool] | None = None) -> list[Issue]:
    kind = kind_of(path)
    if kind is None:
        return []
    lines = text.split("\n")
    out: list[Issue] = []
    add = lambda line, rule, level, msg: out.append(Issue(path, line, rule, level, msg))  # noqa: E731
    meta, head_end = _meta(lines)
    head_line = 1 + next((n for n, l in enumerate(lines) if l.startswith("# ")), 0)

    if kind in ("task", "project"):
        st = meta.get("状態")
        if st is None or not st[1]:
            add(st[0] if st else head_line, "状態", "error", "冒頭に `- 状態:` を書く（planned・doing・waiting・done・dropped のどれか）")
        elif st[1].lower() not in STATES:
            if st[1] == "未確認":
                add(st[0], "状態", "warn", "状態が「未確認」。planned・doing・waiting・done・dropped のどれかに決める")
            elif st[1].lower() in READABLE or st[1] in READABLE:
                add(st[0], "状態", "warn", f"状態「{st[1]}」は `{READABLE.get(st[1].lower(), READABLE.get(st[1]))}` と書く")
            else:
                add(st[0], "状態", "error", f"状態「{st[1]}」は読めない。planned・doing・waiting・done・dropped のどれかにする")
        status = READABLE.get((st[1] if st else "").lower(), (st[1] if st else "").lower())
        open_ = status not in ("done", "dropped")
        for key in ("期限", "予定日", "確認日", "開始日", "終了日"):
            f = meta.get(key)
            if not f or not f[1] or f[1] == "未確認" and key != "期限":
                continue
            if f[1] == "未確認":
                if open_ and kind == "task":
                    add(f[0], "期限", "warn", "期限が「未確認」。仮の日付を決めて `YYYY-MM-DD（仮）` と書く（期限という考え方がなければ `なし`）")
            elif not _date_ok(f[1]):
                add(f[0], key, "error", f"{key}「{f[1]}」は日付として読めない。`YYYY-MM-DD` で書く")
        if kind == "task":
            if open_ and not (meta.get("期限") or (0, ""))[1]:
                add((meta.get("期限") or (head_line, ""))[0], "期限", "warn", "期限が空。仮の日付を決めて `YYYY-MM-DD（仮）` と書く（期限という考え方がなければ `なし`）")
            if status == "waiting" and not (meta.get("確認日") or (0, ""))[1]:
                add(st[0] if st else head_line, "確認日", "warn", "待ちのタスクに `- 次回確認日: YYYY-MM-DD` を書く")
        need = ("次のアクション",) if kind == "task" else ("現在フェーズ", "次のアクション")
        for key in need:
            if key not in meta:
                add(head_line, key, "warn", f"冒頭に `- {key}:` を書く（1文。分からなければ「未確認」）")
        if kind == "project" and path.lower().endswith("readme.md") and len(lines) > README_LINES + 5:
            add(1, "長さ", "warn", f"案件の README が {len(lines)}行。{README_LINES}行程度に収め、詳しい記録は経緯.md や詳細記録へ移す")

    elif kind == "incident":
        st = meta.get("状態")
        if st and st[1] and st[1] not in INCIDENT_STATES:
            add(st[0], "状態", "warn", f"Incident の状態「{st[1]}」は opened・mitigated・waiting_external・closed のどれかにする")

    elif kind == "daily":
        _daily(lines, add)

    if exists is not None:
        base = posixpath.dirname(path)
        for n, line in enumerate(lines):
            for m in LINK.finditer(line):
                href = m.group(1)
                if re.match(r"^[a-z][a-z0-9+.-]*:", href, re.I) or href.startswith("#"):
                    continue
                target = urllib.parse.unquote(href.split("#", 1)[0])
                if not target:
                    continue
                rel = posixpath.normpath(posixpath.join(base, target))
                if rel.startswith("..") or not exists(nfc(rel)):
                    add(n + 1, "リンク", "warn", f"リンク先「{target}」がない")
    return out


def _daily(lines: list[str], add) -> None:
    section = ""
    block: dict | None = None
    blocks: list[dict] = []
    for n, line in enumerate(lines):
        if line.startswith("## "):
            section = line[3:].strip()
            block = None
            continue
        if section == "作業ログ":
            if line.startswith("### "):
                if not BLOCK.match(line):
                    add(n + 1, "作業ログの見出し", "error", "作業ログの見出しは `### HH:MM〜HH:MM 作業名`（記録中は `### HH:MM〜 作業名`）にする")
                block = {"line": n + 1, "keys": set(), "running": bool(re.match(rf"^###\s+{TIME}〜\s*(?!{TIME})", line))
                         and "（終了時刻未記録）" not in line, "progress": 0, "in": ""}
                blocks.append(block)
                continue
            if block is not None:
                m = FIELD.match(line.strip())
                if m and not line.startswith((" ", "\t")):
                    block["keys"].add(m.group(1))
                    block["in"] = m.group(1)
                    if m.group(1) == "進捗" and m.group(2).strip():
                        block["progress"] += 1
                elif line.strip() and line.startswith((" ", "\t")) and block["in"] == "進捗":
                    block["progress"] += 1
        elif section == "予定":
            if line.strip().startswith(("-", "*")) and not PLAN.match(line.strip()):
                add(n + 1, "予定の形", "warn", "予定は `- HH:MM〜HH:MM 件名`（終了が分からなければ `- HH:MM 件名`）の1件1行にする")
    for b in blocks:
        missing = [k for k in ("関連", "進捗", "残課題") if k not in b["keys"]]
        if missing:
            add(b["line"], "作業ログの項目", "warn", f"作業ログに `- {'`・`- '.join(missing)}:` がない（関連・進捗・残課題の3項目にする）")
        if b["progress"] > 3:
            add(b["line"], "進捗の行数", "warn", f"進捗が {b['progress']}行。1〜3行に要約し、詳しい内容はタスクの作業ログか報告ファイルに置く")
    running = [b for b in blocks if b["running"]]
    for b in running[:-1]:
        add(b["line"], "記録中", "warn", "終了時刻のない作業ログが2つ以上ある。終わった時刻を入れるか `（終了時刻未記録）` を付ける")


def check_wiki(store: WikiStore, today: dt.date | None = None) -> list[Issue]:
    """タスク・案件・Incident・Notes と、直近の Daily を検査する。"""
    today = today or dt.date.today()
    since = (today - dt.timedelta(days=DAILY_DAYS)).isoformat()
    files: dict[str, str] = {}
    known: set[str] = set()
    for dirpath, dirnames, filenames in os.walk(store.root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in store.excludes]
        for name in filenames:
            if name.startswith("."):
                continue
            rel = nfc(os.path.relpath(os.path.join(dirpath, name), store.root).replace(os.sep, "/"))
            known.add(rel)
            kind = kind_of(rel)
            if kind is None:
                continue
            if kind == "daily" and DAILY.match(rel).group(1) < since:  # type: ignore[union-attr]
                continue
            files[rel] = os.path.join(dirpath, name)
    out: list[Issue] = []
    for rel, full in sorted(files.items()):
        try:
            text = open(full, encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        out.extend(check(rel, text, lambda p: p in known))
    return out


def check_file(store: WikiStore, rel: str) -> list[Issue]:
    try:
        text = store.read(rel).text
    except Exception:
        return []

    def exists(p: str) -> bool:
        try:
            return store.resolve(p).exists()
        except Exception:
            return False

    return check(rel, text, exists)
