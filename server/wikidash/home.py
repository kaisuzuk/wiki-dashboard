"""ホーム（6区分の集計）に使うファイルをまとめて読む。

区分の判定は画面（web/src/home.ts）で行う。サーバーは対象のファイルを集めて返すだけにする。
- タスク：3_tasks の下の Markdown（サブフォルダーも含む）
- 案件：2_projects の各フォルダーの README.md と、2_projects 直下の Markdown
- Daily：1_daily の下の YYYY-MM-DD.md のうち、since 以降の日付のもの
"""

from __future__ import annotations

import datetime as dt
import os
import re
from pathlib import Path

from .wiki.store import WikiStore, nfc

DAILY_NAME = re.compile(r"^(\d{4}-\d{2}-\d{2})\.md$")


def _walk(store: WikiStore, rel: str) -> list[tuple[str, Path]]:
    """rel の下の Markdown を (相対パス, 実パス) で返す。隠し・除外フォルダーは飛ばす。"""
    base = store.root / rel
    out: list[tuple[str, Path]] = []
    if not base.is_dir():
        return out
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in store.excludes]
        for name in filenames:
            if name.startswith((".", "_")) or not name.lower().endswith(".md"):
                continue
            full = Path(dirpath) / name
            out.append((nfc(full.relative_to(store.root).as_posix()), full))
    return out


def collect(store: WikiStore, since: dt.date) -> list[dict]:
    files: list[tuple[str, Path]] = list(_walk(store, "3_tasks"))
    for rel, full in _walk(store, "2_projects"):
        depth = rel.count("/")
        if depth == 1 or (depth == 2 and full.name.lower() == "readme.md"):
            files.append((rel, full))
    for rel, full in _walk(store, "1_daily"):
        m = DAILY_NAME.match(full.name)
        if m and m.group(1) >= since.isoformat():
            files.append((rel, full))
    out = []
    for rel, full in sorted(files):
        try:
            data = full.read_bytes()
            mtime = full.stat().st_mtime
        except OSError:
            continue
        out.append({"path": rel, "text": data.decode("utf-8", errors="replace"), "mtime": mtime})
    return out
