"""Wiki のファイルの一覧・読み込み・書き込み。

パスは Wiki のルートからの相対パス（区切りは "/"）で受け渡しする。
"""

from __future__ import annotations

import hashlib
import os
import re
import sys
import tempfile
import unicodedata
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

TEXT_SUFFIXES = {".md", ".txt", ".csv", ".json", ".yml", ".yaml"}
IMAGE_TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".webp": "image/webp", ".bmp": "image/bmp", ".svg": "image/svg+xml",
}
_NUM = re.compile(r"(\d+)")


class PathError(ValueError):
    """Wiki の外や、扱わないフォルダーを指すパス。"""


class NotFound(FileNotFoundError):
    pass


class Conflict(Exception):
    """書き込み前に、ほかの誰かがファイルを変更していた。"""

    def __init__(self, current_hash: str | None):
        super().__init__("conflict")
        self.current_hash = current_hash


@dataclass(frozen=True)
class Entry:
    name: str
    path: str
    kind: str  # "dir" | "file"


@dataclass(frozen=True)
class FileData:
    path: str
    text: str
    hash: str
    mtime: float


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def nfc(name: str) -> str:
    """macOS は名前を NFD で返すことがある。画面と通知でパスを一致させるため NFC にそろえる。"""
    return unicodedata.normalize("NFC", name) if sys.platform == "darwin" else name


def _natural_key(name: str):
    return [int(p) if p.isdigit() else p.lower() for p in _NUM.split(name)]


class WikiStore:
    def __init__(self, root: Path, excludes: tuple[str, ...] = ()):
        self.root = root.resolve()
        self.excludes = set(excludes)

    # --- パス ---
    def resolve(self, rel: str) -> Path:
        if rel.startswith("/") or "\\" in rel:
            raise PathError(rel)
        pure = PurePosixPath(rel.strip("/"))
        if ".." in pure.parts:
            raise PathError(rel)
        if any(part in self.excludes or part.startswith(".") for part in pure.parts):
            raise PathError(rel)
        target = (self.root / pure).resolve()
        if target != self.root and not target.is_relative_to(self.root):
            raise PathError(rel)
        return target

    def relpath(self, path: Path) -> str:
        return path.resolve().relative_to(self.root).as_posix()

    def is_visible(self, rel: str) -> bool:
        parts = PurePosixPath(rel).parts
        return not any(p in self.excludes or p.startswith(".") for p in parts)

    # --- 一覧 ---
    def list_dir(self, rel: str = "") -> list[Entry]:
        target = self.resolve(rel)
        if not target.is_dir():
            raise NotFound(rel)
        dirs: list[Entry] = []
        files: list[Entry] = []
        with os.scandir(target) as it:
            for e in it:
                if e.name in self.excludes or e.name.startswith("."):
                    continue
                name = nfc(e.name)
                path = f"{rel.strip('/')}/{name}" if rel.strip("/") else name
                if e.is_dir(follow_symlinks=False):
                    dirs.append(Entry(name, path, "dir"))
                elif e.is_file(follow_symlinks=False):
                    files.append(Entry(name, path, "file"))
        dirs.sort(key=lambda x: _natural_key(x.name))
        files.sort(key=lambda x: _natural_key(x.name))
        return dirs + files

    # --- 読み書き ---
    def read(self, rel: str) -> FileData:
        target = self.resolve(rel)
        if not target.is_file():
            raise NotFound(rel)
        data = target.read_bytes()
        return FileData(rel, data.decode("utf-8", errors="replace"), digest(data), target.stat().st_mtime)

    def image(self, rel: str) -> tuple[Path, str]:
        """画像のファイルと Content-Type。画像の拡張子でなければ PathError。"""
        target = self.resolve(rel)
        media = IMAGE_TYPES.get(target.suffix.lower())
        if media is None:
            raise PathError(rel)
        if not target.is_file():
            raise NotFound(rel)
        return target, media

    def current_hash(self, rel: str) -> str | None:
        target = self.resolve(rel)
        return digest(target.read_bytes()) if target.is_file() else None

    def write(self, rel: str, text: str, base_hash: str | None) -> FileData:
        """base_hash が今のファイルと違えば Conflict。新規作成は base_hash=None。"""
        target = self.resolve(rel)
        if target.suffix.lower() not in TEXT_SUFFIXES:
            raise PathError(rel)
        current = digest(target.read_bytes()) if target.exists() else None
        if current != base_hash:
            raise Conflict(current)
        data = text.encode("utf-8")
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".wikidash-", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            if target.exists():
                os.chmod(tmp, target.stat().st_mode & 0o777)
            os.replace(tmp, target)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise
        return FileData(rel, text, digest(data), target.stat().st_mtime)
