"""Wiki 本体（WSL 側）から OneDrive のフォルダーへ、一方向に写す。

- 変わったファイルだけを写す（大きさと更新時刻で判定）
- 写し先にだけ新しい変更があれば（OneDrive 側で編集された可能性）、写さずに知らせる
- 本体で消したファイルは、前回写した後に写し先で変更されていなければ消す
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import orjson

log = logging.getLogger(__name__)

SKIP_NAMES = {".git"}
MTIME_SLACK = 2.0  # Windows 側のファイルシステムの時刻の粗さを吸収する


@dataclass
class MirrorResult:
    copied: list[str] = field(default_factory=list)
    deleted: list[str] = field(default_factory=list)
    conflicts: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.conflicts

    def as_dict(self) -> dict:
        return {"copied": self.copied, "deleted": self.deleted, "conflicts": self.conflicts}


def _walk(root: Path) -> dict[str, os.stat_result]:
    files: dict[str, os.stat_result] = {}
    if not root.is_dir():
        return files
    stack = [root]
    while stack:
        d = stack.pop()
        with os.scandir(d) as it:
            for e in it:
                if e.name in SKIP_NAMES or e.name.startswith(".wikidash-"):
                    continue
                if e.is_dir(follow_symlinks=False):
                    stack.append(Path(e.path))
                elif e.is_file(follow_symlinks=False):
                    files[Path(e.path).relative_to(root).as_posix()] = e.stat(follow_symlinks=False)
    return files


def mirror_once(src: Path, dst: Path, last_sync: float, dry_run: bool = False) -> MirrorResult:
    """src を dst に写す。last_sync は前回写し終えた時刻（初回は 0）。"""
    result = MirrorResult()
    s_files = _walk(src)
    d_files = _walk(dst)

    to_copy: list[str] = []
    to_delete: list[str] = []
    for rel, s in s_files.items():
        d = d_files.get(rel)
        if d is None:
            to_copy.append(rel)
        elif d.st_size != s.st_size or abs(d.st_mtime - s.st_mtime) > MTIME_SLACK:
            if d.st_mtime > s.st_mtime + MTIME_SLACK and d.st_mtime > last_sync + MTIME_SLACK:
                result.conflicts.append(rel)  # 写し先のほうが新しい
            else:
                to_copy.append(rel)
    for rel, d in d_files.items():
        if rel not in s_files:
            if d.st_mtime > last_sync + MTIME_SLACK:
                result.conflicts.append(rel)  # 写し先にだけあり、前回の後に作られた
            else:
                to_delete.append(rel)

    result.conflicts.sort()
    if result.conflicts or dry_run:
        result.copied, result.deleted = sorted(to_copy), sorted(to_delete)
        return result

    for rel in sorted(to_copy):
        target = dst / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src / rel, target)
        result.copied.append(rel)
    for rel in sorted(to_delete):
        (dst / rel).unlink(missing_ok=True)
        result.deleted.append(rel)
    _remove_empty_dirs(dst, {str(Path(r).parent) for r in result.deleted})
    return result


def _remove_empty_dirs(root: Path, rels: set[str]) -> None:
    for rel in sorted(rels, key=len, reverse=True):
        d = root / rel
        while d != root and d.is_dir() and not any(d.iterdir()):
            d.rmdir()
            d = d.parent


class Mirror:
    """保存の数秒〜数分後にまとめて写す。"""

    def __init__(self, src: Path, dst: Path, state_file: Path, delay: float, notify: Callable[[dict], None]):
        self.src, self.dst, self.state_file, self.delay, self.notify = src, dst, state_file, delay, notify
        self._timer: asyncio.TimerHandle | None = None
        self._lock = asyncio.Lock()
        self.last_result: MirrorResult | None = None

    @property
    def last_sync(self) -> float:
        try:
            return float(orjson.loads(self.state_file.read_bytes())["last_sync"])
        except (FileNotFoundError, KeyError, ValueError, orjson.JSONDecodeError):
            return 0.0

    def _save(self, t: float) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        self.state_file.write_bytes(orjson.dumps({"last_sync": t}))

    def schedule(self, delay: float | None = None) -> None:
        loop = asyncio.get_running_loop()
        if self._timer:
            self._timer.cancel()
        self._timer = loop.call_later(self.delay if delay is None else delay,
                                      lambda: asyncio.ensure_future(self.run()))

    async def run(self) -> MirrorResult:
        async with self._lock:
            started = time.time()
            result = await asyncio.to_thread(mirror_once, self.src, self.dst, self.last_sync)
            if result.ok:
                self._save(started)
            self.last_result = result
            log.info("mirror: %d copied, %d deleted, %d conflicts",
                     len(result.copied), len(result.deleted), len(result.conflicts))
            self.notify({"type": "mirror", "at": started, **result.as_dict()})
            return result

    def status(self) -> dict:
        return {
            "target": str(self.dst),
            "lastSync": self.last_sync or None,
            "pending": self._timer is not None and not self._timer.cancelled()
            and self._timer.when() > asyncio.get_running_loop().time(),
            "conflicts": self.last_result.conflicts if self.last_result else [],
        }
