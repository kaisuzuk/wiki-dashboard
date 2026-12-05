"""索引と一覧（_index.md）を作り直す（F-46）。コミットのときに呼ぶ。

各フォルダーの直下に `_index.md` を置く。中身はファイルから毎回作り直すので、手で書き換えても次のコミットで上書きされる。
内容が変わらなければ書かない（日付などの毎回変わる値は入れない）。

- 3_tasks/_index.md：タスクを状態ごとの表にする（進行中・待ち・予定・状態が読めない・完了と中止）
- 2_projects/_index.md：案件の表（状態・期限・タスクの残り）
- 1_daily/_index.md：週ごとの Daily と Weekly の一覧（新しい順）
- 4_incidents/_index.md・5_notes/_index.md：ノートの一覧（最初の見出しを題名にする）
"""

from __future__ import annotations

import datetime as dt
import os
import posixpath
import re
from dataclasses import dataclass, field
from pathlib import Path

from .wiki.store import Conflict, NotFound, WikiStore, nfc

INDEX = "_index.md"
NOTICE = "<!-- wikidash がコミットのときに作り直す。手で書き換えても次のコミットで上書きされる -->"

FIELD = re.compile(r"^[-*]\s+([^:：\s][^:：]*?)\s*[:：]\s*(.*)$")
LINK = re.compile(r"\[([^\]]*)\]\(<?([^)>]+)>?\)")
DAILY = re.compile(r"^(\d{4}-\d{2}-\d{2})\.md$")
ALIAS = {"ステータス": "状態", "期日": "期限", "締切": "期限", "締め切り": "期限", "プロジェクト": "案件",
         "待ち先": "待ち", "待ち相手": "待ち"}
STATUS = {"planned": "planned", "todo": "planned", "未着手": "planned", "予定": "planned",
          "doing": "doing", "進行中": "doing", "作業中": "doing", "対応中": "doing",
          "waiting": "waiting", "待ち": "waiting",
          "done": "done", "完了": "done", "dropped": "dropped", "中止": "dropped"}  # web/src/home.ts の STATUS と同じ
WEEKDAY = "月火水木金土日"


@dataclass
class Doc:
    path: str
    title: str
    fields: dict[str, str] = field(default_factory=dict)

    @property
    def status(self) -> str | None:
        return STATUS.get(self.fields.get("状態", "").strip().lower())

    def date(self, key: str) -> str:
        v = self.fields.get(key, "").strip().replace("/", "-")
        try:
            return dt.date.fromisoformat(v).isoformat()
        except ValueError:
            return self.fields.get(key, "").strip()


def parse(path: str, text: str) -> Doc:
    title = posixpath.splitext(posixpath.basename(path))[0]
    fields: dict[str, str] = {}
    seen_title = False
    for line in text.splitlines():
        if line.startswith("## "):
            break
        if line.startswith("# ") and not seen_title:
            title, seen_title = line[2:].strip() or title, True
            continue
        m = FIELD.match(line.strip())
        if m:
            key = ALIAS.get(m.group(1), m.group(1))
            fields.setdefault(key, m.group(2).strip())
    return Doc(path, title, fields)


def _walk(store: WikiStore, top: str) -> list[tuple[str, Path]]:
    base = store.root / top
    out: list[tuple[str, Path]] = []
    if not base.is_dir():
        return out
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d not in store.excludes)
        for name in filenames:
            if name.startswith((".", "_")) or not name.lower().endswith(".md"):
                continue
            full = Path(dirpath) / name
            out.append((nfc(full.relative_to(store.root).as_posix()), full))
    return sorted(out)


def _read(full: Path) -> str:
    try:
        return full.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _href(frm: str, to: str) -> str:
    rel = posixpath.relpath(to, posixpath.dirname(frm) or ".")
    return f"<{rel}>" if re.search(r"[\s()<>]", rel) else rel


def _cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ").strip()


def _link(frm: str, doc: Doc) -> str:
    return f"[{_cell(doc.title).replace(']', '')}]({_href(frm, doc.path)})"


def _table(head: list[str], rows: list[list[str]]) -> list[str]:
    return ["| " + " | ".join(head) + " |", "|" + " --- |" * len(head), *("| " + " | ".join(r) + " |" for r in rows), ""]


def _project_of(task: Doc, projects: dict[str, Doc]) -> Doc | None:
    raw = task.fields.get("案件", "").strip()
    if not raw:
        return None
    m = LINK.search(raw)
    if m:
        target = posixpath.normpath(posixpath.join(posixpath.dirname(task.path), m.group(2)))
        if target in projects:
            return projects[target]
        raw = m.group(1)
    for p in projects.values():
        if raw in (p.title, posixpath.basename(posixpath.dirname(p.path))):
            return p
    return None


def _projects(store: WikiStore) -> dict[str, Doc]:
    out = {}
    for rel, full in _walk(store, "2_projects"):
        depth = rel.count("/")
        if depth == 1 or (depth == 2 and full.name.lower() == "readme.md"):
            doc = parse(rel, _read(full))
            if full.name.lower() == "readme.md" and doc.title.lower() == "readme":
                doc.title = posixpath.basename(posixpath.dirname(rel))
            out[rel] = doc
    return out


def tasks_index(store: WikiStore) -> str:
    me = f"3_tasks/{INDEX}"
    tasks = [parse(rel, _read(full)) for rel, full in _walk(store, "3_tasks")]
    projects = _projects(store)

    def proj(t: Doc) -> str:
        p = _project_of(t, projects)
        return _link(me, p) if p else _cell(t.fields.get("案件", ""))

    def by_due(t: Doc):
        return (t.date("期限") or "9999", t.date("予定日") or "9999", t.title)

    groups = {k: sorted([t for t in tasks if t.status == k], key=by_due) for k in ("doing", "waiting", "planned")}
    unknown = sorted([t for t in tasks if t.status is None], key=lambda t: t.title)
    closed = sorted([t for t in tasks if t.status in ("done", "dropped")], key=lambda t: t.path)
    counts = "・".join(f"{label} {n}" for label, n in (
        ("進行中", len(groups["doing"])), ("待ち", len(groups["waiting"])), ("予定", len(groups["planned"])),
        ("状態が読めない", len(unknown)), ("完了・中止", len(closed))))
    out = ["# タスク一覧", "", NOTICE, "", f"全 {len(tasks)}件（{counts}）", ""]
    if groups["doing"]:
        out += [f"## 進行中（{len(groups['doing'])}）", ""]
        out += _table(["タスク", "期限", "案件"], [[_link(me, t), t.date("期限"), proj(t)] for t in groups["doing"]])
    if groups["waiting"]:
        out += [f"## 待ち（{len(groups['waiting'])}）", ""]
        out += _table(["タスク", "待ち", "確認日", "期限", "案件"],
                      [[_link(me, t), _cell(t.fields.get("待ち", "")), t.date("確認日"), t.date("期限"), proj(t)]
                       for t in groups["waiting"]])
    if groups["planned"]:
        out += [f"## 予定（{len(groups['planned'])}）", ""]
        out += _table(["タスク", "予定日", "期限", "案件"],
                      [[_link(me, t), t.date("予定日"), t.date("期限"), proj(t)] for t in groups["planned"]])
    if unknown:
        out += [f"## 状態が読めない（{len(unknown)}）", ""]
        out += _table(["タスク", "状態の値"], [[_link(me, t), _cell(t.fields.get("状態", "")) or "（なし）"] for t in unknown])
    if closed:
        out += [f"## 完了・中止（{len(closed)}）", ""]
        out += [f"- {_link(me, t)}（{'完了' if t.status == 'done' else '中止'}）" for t in closed] + [""]
    return "\n".join(out)


def projects_index(store: WikiStore) -> str:
    me = f"2_projects/{INDEX}"
    projects = _projects(store)
    tasks = [parse(rel, _read(full)) for rel, full in _walk(store, "3_tasks")]
    label = {"planned": "予定", "doing": "進行中", "waiting": "待ち", "done": "完了", "dropped": "中止"}
    rows = []
    order = {"doing": 0, "waiting": 1, "planned": 2, None: 3, "done": 4, "dropped": 5}
    for p in sorted(projects.values(), key=lambda p: (order[p.status], p.title)):
        mine = [t for t in tasks if _project_of(t, projects) is p]
        left = [t for t in mine if t.status not in ("done", "dropped")]
        dues = sorted(d for t in left if (d := t.date("期限")) and re.match(r"\d{4}-", d))
        rows.append([_link(me, p), label.get(p.status or "", _cell(p.fields.get("状態", ""))), p.date("期限"),
                     f"{len(left)} / {len(mine)}" if mine else "", dues[0] if dues else ""])
    out = ["# 案件一覧", "", NOTICE, "", f"全 {len(projects)}件", ""]
    out += _table(["案件", "状態", "期限", "タスクの残り / 全部", "タスクのいちばん近い期限"], rows)
    return "\n".join(out)


def daily_index(store: WikiStore) -> str:
    me = f"1_daily/{INDEX}"
    weeks: dict[str, list[str]] = {}
    weekly: dict[str, str] = {}
    for rel, full in _walk(store, "1_daily"):
        m = DAILY.match(full.name)
        if m:
            try:
                day = dt.date.fromisoformat(m.group(1))
            except ValueError:
                continue
            y, w, _ = day.isocalendar()
            weeks.setdefault(f"{y}-W{w:02d}", []).append(
                f"[{day.isoformat()}（{WEEKDAY[day.weekday()]}）]({_href(me, rel)})")
        elif re.match(r"^\d{4}-W\d{2}\.md$", full.name):
            weekly[full.name[:-3]] = f"[週の振り返り]({_href(me, rel)})"
    out = ["# Daily 一覧", "", NOTICE, ""]
    for wk in sorted(set(weeks) | set(weekly), reverse=True):
        items = sorted(weeks.get(wk, []), reverse=True)
        if wk in weekly:
            items.insert(0, weekly[wk])
        out += [f"## {wk}", "", *(f"- {i}" for i in items), ""]
    return "\n".join(out)


def notes_index(store: WikiStore, top: str, heading: str, newest_first: bool) -> str:
    me = f"{top}/{INDEX}"
    docs = [parse(rel, _read(full)) for rel, full in _walk(store, top)]
    docs.sort(key=lambda d: d.path, reverse=newest_first)
    out = [f"# {heading}", "", NOTICE, "", f"全 {len(docs)}件", ""]
    folder = None
    for d in docs:
        sub = posixpath.dirname(d.path)[len(top) + 1:]
        if sub != folder and sub:
            out += ["", f"## {sub}", ""]
        folder = sub
        out.append(f"- {_link(me, d)}")
    return "\n".join(out) + "\n"


def build(store: WikiStore) -> dict[str, str]:
    out: dict[str, str] = {}
    makers = {
        "1_daily": lambda: daily_index(store),
        "2_projects": lambda: projects_index(store),
        "3_tasks": lambda: tasks_index(store),
        "4_incidents": lambda: notes_index(store, "4_incidents", "障害一覧", True),
        "5_notes": lambda: notes_index(store, "5_notes", "ノート一覧", False),
    }
    for top, make in makers.items():
        if (store.root / top).is_dir() and top not in store.excludes:
            out[f"{top}/{INDEX}"] = make()
    return out


def regenerate(store: WikiStore) -> list[str]:
    """作り直して、中身が変わったファイルのパスを返す。"""
    changed = []
    for rel, text in build(store).items():
        try:
            cur = store.read(rel)
            if cur.text == text:
                continue
            base = cur.hash
        except NotFound:
            base = None
        try:
            store.write(rel, text, base)
            changed.append(rel)
        except Conflict:
            continue
    return changed
