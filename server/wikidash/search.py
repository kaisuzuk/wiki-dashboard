"""ファイル名の一覧と全文検索（Wiki と子セッションのリポジトリ）。

- 対象のファイルは、Wiki は除外フォルダーと隠しファイルを除いたすべて、
  リポジトリは git 管理なら `git ls-files --cached --others --exclude-standard`（.gitignore に従う）、
  そうでなければフォルダーをたどる。どちらもエクスプローラーと同じ除外（.git・node_modules など）をかける。
- 本文はメモリに持ち、ファイルの更新時刻と大きさが変わったものだけ読み直す（読み直しは検索のときに行う）。
  検索は持っている本文を順に調べる。Wiki の大きさ（数千ファイル）なら、索引を作るより速く、正規表現も同じ形で扱える。
- 文字の検索はこのプロセスで行う（re.escape した文字列は時間がかからない）。正規表現は別のプロセスで動かし、
  REGEX_TIMEOUT 秒で打ち切る（パターンによっては止まらなくなるため）。
"""

from __future__ import annotations

import asyncio
import fnmatch
import json
import os
import re
import subprocess
import sys
import threading
import unicodedata
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from .wiki.store import nfc

MAX_MATCHES = 1000  # これを超えたら打ち切って知らせる
MAX_FILE = 1_000_000  # これより大きいファイルは本文を調べない
LINE_MAX = 240  # 結果に出す1行の長さ
REGEX_TIMEOUT = 5.0


@dataclass
class _Cached:
    mtime: float
    size: int
    text: str | None  # 文字として読めないもの（バイナリ）は None


class SearchError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class FileSet:
    """1つのフォルダー（Wiki かリポジトリ）のファイルと本文。"""

    def __init__(self, root: Path, excludes: tuple[str, ...], use_git: bool = False):
        self.root = root.resolve()
        self.excludes = set(excludes)
        self.use_git = use_git
        self._cache: dict[str, _Cached] = {}
        self._lock = threading.Lock()

    def _visible(self, rel: str) -> bool:
        return not any(p in self.excludes or p.startswith(".") for p in PurePosixPath(rel).parts)

    def _git_files(self) -> list[str] | None:
        try:
            out = subprocess.run(
                ["git", "-C", str(self.root), "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
                capture_output=True, timeout=20, check=True,
            ).stdout
        except (OSError, subprocess.SubprocessError):
            return None
        return [p for p in out.decode("utf-8", "replace").split("\0") if p]

    def _walk(self) -> list[str]:
        files: list[str] = []
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = [d for d in dirnames if d not in self.excludes and not d.startswith(".")]
            base = Path(dirpath).relative_to(self.root).as_posix()
            for f in filenames:
                if not f.startswith("."):
                    files.append(f if base == "." else f"{base}/{f}")
        return files

    def files(self) -> list[str]:
        """ファイルの一覧（ファイルシステム上の名前のまま。表示には nfc をかける）。"""
        names = self._git_files() if self.use_git else None
        if names is None:
            names = self._walk()
        return sorted((n for n in names if self._visible(n) and (self.root / n).is_file()), key=lambda n: nfc(n).lower())

    def texts(self, names: list[str]) -> list[tuple[str, str]]:
        """（表示用のパス, 本文）。変わったファイルだけ読み直す。"""
        out: list[tuple[str, str]] = []
        seen: set[str] = set()
        with self._lock:
            for n in names:
                p = self.root / n
                try:
                    st = p.stat()
                except OSError:
                    continue
                seen.add(n)
                c = self._cache.get(n)
                if c is None or c.mtime != st.st_mtime or c.size != st.st_size:
                    text = None
                    if st.st_size <= MAX_FILE:
                        try:
                            data = p.read_bytes()
                            if b"\0" not in data[:8000]:
                                text = unicodedata.normalize("NFC", data.decode("utf-8", "replace"))
                        except OSError:
                            pass
                    c = _Cached(st.st_mtime, st.st_size, text)
                    self._cache[n] = c
                if c.text is not None:
                    out.append((nfc(n), c.text))
            for gone in set(self._cache) - seen:
                del self._cache[gone]
        return out


def _in_dir(path: str, scope: str) -> bool:
    """対象フォルダーの絞り込み。カンマ区切り。* か ? があればパターン、なければそのフォルダー（またはパスの始まり）。"""
    parts = [s.strip().strip("/") for s in scope.split(",") if s.strip().strip("/")]
    if not parts:
        return True
    for s in parts:
        if any(ch in s for ch in "*?["):
            if fnmatch.fnmatch(path, s) or fnmatch.fnmatch(path, f"{s}/*") or fnmatch.fnmatch(path, f"*/{s}") or fnmatch.fnmatch(path, f"*/{s}/*"):
                return True
        elif path.startswith(s):
            return True
    return False


def _clip(line: str, ranges: list[list[int]]) -> tuple[str, list[list[int]], int]:
    """長い行は最初の一致の前後だけにする（切った分だけ範囲をずらす）。"""
    if len(line) <= LINE_MAX:
        return line, ranges, 0
    start = max(0, ranges[0][0] - 40)
    end = start + LINE_MAX
    cut = line[start:end]
    return cut, [[a - start, min(b, end) - start] for a, b in ranges if a < end], start


def scan(files: list[tuple[str, str]], pattern: re.Pattern[str], limit: int = MAX_MATCHES) -> dict:
    """本文を1行ずつ調べ、ファイルごとに一致した行を返す。"""
    results = []
    total = 0
    truncated = False
    for path, text in files:
        hits = []
        count = 0
        for no, line in enumerate(text.splitlines(), 1):
            ranges = [[m.start(), m.end()] for m in pattern.finditer(line) if m.end() > m.start()]
            if not ranges:
                continue
            count += len(ranges)
            if total + len(hits) < limit:
                shown, rs, offset = _clip(line, ranges)
                hits.append({"line": no, "text": shown, "ranges": rs, "offset": offset})
            else:
                truncated = True
        if hits:
            results.append({"path": path, "count": count, "matches": hits})
            total += len(hits)
        if truncated:
            break
    return {"results": results, "matches": sum(r["count"] for r in results), "files": len(results), "truncated": truncated}


def compile_pattern(q: str, case: bool, regex: bool) -> re.Pattern[str]:
    flags = 0 if case else re.IGNORECASE
    try:
        return re.compile(q if regex else re.escape(q), flags)
    except re.error as e:
        raise SearchError("bad_regex") from e


async def search(fs: FileSet, q: str, *, case: bool = False, regex: bool = False, scope: str = "") -> dict:
    if not q:
        return {"results": [], "matches": 0, "files": 0, "truncated": False}
    pattern = compile_pattern(q, case, regex)

    def collect() -> list[tuple[str, str]]:
        return [(p, t) for p, t in fs.texts(fs.files()) if _in_dir(p, scope)]

    files = await asyncio.to_thread(collect)
    if not regex:
        return await asyncio.to_thread(scan, files, pattern)
    return await _scan_in_worker(files, q, case)


async def _scan_in_worker(files: list[tuple[str, str]], q: str, case: bool) -> dict:
    """正規表現は別のプロセスで調べ、時間がかかりすぎたら止める。"""
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-I", "-c", _WORKER,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    payload = json.dumps({"q": q, "case": case, "files": files, "limit": MAX_MATCHES, "line_max": LINE_MAX}).encode()
    try:
        out, _ = await asyncio.wait_for(proc.communicate(payload), REGEX_TIMEOUT)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise SearchError("timeout") from None
    if proc.returncode != 0:
        raise SearchError("bad_regex")
    return json.loads(out)


# 別のプロセスで動かす正規表現の検索（scan と同じ結果の形）
_WORKER = r"""
import json, re, sys
a = json.loads(sys.stdin.buffer.read())
p = re.compile(a["q"], 0 if a["case"] else re.IGNORECASE)
limit, line_max = a["limit"], a["line_max"]
results, total, truncated = [], 0, False
for path, text in a["files"]:
    hits, count = [], 0
    for no, line in enumerate(text.splitlines(), 1):
        ranges = [[m.start(), m.end()] for m in p.finditer(line) if m.end() > m.start()]
        if not ranges:
            continue
        count += len(ranges)
        if total + len(hits) < limit:
            offset = 0
            if len(line) > line_max:
                offset = max(0, ranges[0][0] - 40)
                end = offset + line_max
                ranges = [[x - offset, min(y, end) - offset] for x, y in ranges if x < end]
                line = line[offset:end]
            hits.append({"line": no, "text": line, "ranges": ranges, "offset": offset})
        else:
            truncated = True
    if hits:
        results.append({"path": path, "count": count, "matches": hits})
        total += len(hits)
    if truncated:
        break
sys.stdout.write(json.dumps({"results": results, "matches": sum(r["count"] for r in results), "files": len(results), "truncated": truncated}))
"""
