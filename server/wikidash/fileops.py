"""エクスプローラーからのファイル操作：作成・名前の変更（移動）・削除（ゴミ箱）・元に戻す。

- 名前を変える・移すときは、ほかのノートからその場所への相対リンクを新しい場所に書き換える。
  移したノートの中の、外を指す相対リンクも書き換える。
- 削除は Wiki の外のゴミ箱（状態フォルダー）に移す。`restore` で元の場所に戻す。ゴミ箱は30日で消す。
"""

from __future__ import annotations

import os
import posixpath
import re
import shutil
import tempfile
import time
import uuid
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from urllib.parse import quote, unquote

import orjson

from .wiki.store import TEXT_SUFFIXES, NotFound, PathError, WikiStore, nfc

TRASH_DAYS = 30
BAD_CHARS = re.compile(r'[\\:*?"<>|\x00-\x1f]')  # Windows（OneDrive の写し）で使えない文字
LINK = re.compile(r"(!?\[[^\]\n]*\]\()(\s*)(<[^>\n]*>|[^)\s]+)")
FENCE = re.compile(r"^\s*(```|~~~)")
SCHEME = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")


class Exists(FileExistsError):
    pass


def check_name(rel: str) -> str:
    """作る・変える先のパスを確かめて、区切りの余分を除いた形を返す。"""
    rel = rel.strip().strip("/")
    parts = PurePosixPath(rel).parts if rel else ()
    if not parts:
        raise PathError(rel)
    for p in parts:
        if p in (".", "..") or BAD_CHARS.search(p) or p != p.strip() or p.endswith("."):
            raise PathError(rel)
    return "/".join(parts)


def _write_text(target: Path, text: str) -> None:
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".wikidash-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(text.encode("utf-8"))
        os.chmod(tmp, target.stat().st_mode & 0o777)
        os.replace(tmp, target)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


# --- リンク ---

def _under(path: str, base: str) -> bool:
    return path == base or path.startswith(base + "/")


def _moved(path: str, old: str, new: str) -> str:
    return new + path[len(old):] if _under(path, old) else path


def _rewrite_target(raw: str, src_old: str, src_new: str, old: str, new: str) -> str | None:
    """リンク先 raw（src_old にあったノートのリンク）を、移したあとの形にする。変わらなければ None。"""
    angle = raw.startswith("<") and raw.endswith(">")
    body = raw[1:-1] if angle else raw
    if not body or body.startswith(("#", "/")) or SCHEME.match(body):
        return None
    path, sep, frag = body.partition("#")
    if not path:
        return None
    encoded = "%" in path
    target = posixpath.normpath(posixpath.join(posixpath.dirname(src_old), unquote(path)))
    if target.startswith("../") or target == "..":
        return None
    new_target = _moved(target, old, new)
    if new_target == target and src_new == src_old:
        return None
    rel = posixpath.relpath(new_target, posixpath.dirname(src_new) or ".")
    if path.endswith("/") and not rel.endswith("/"):
        rel += "/"
    if path.startswith("./") and not rel.startswith("."):
        rel = "./" + rel
    if encoded:
        rel = quote(rel, safe="/&=+,;@!$'~-._")
    elif not angle:
        rel = rel.replace(" ", "%20").replace("(", "%28").replace(")", "%29")
    if rel == path:
        return None
    out = rel + sep + frag
    return f"<{out}>" if angle else out


def rewrite_links(text: str, src_old: str, src_new: str, old: str, new: str) -> tuple[str, int]:
    """ノートの本文の相対リンクを書き換える。コードブロックの中は変えない。"""
    count = 0
    lines = text.split("\n")
    fenced = False

    def sub(m: re.Match) -> str:
        nonlocal count
        res = _rewrite_target(m.group(3), src_old, src_new, old, new)
        if res is None:
            return m.group(0)
        count += 1
        return m.group(1) + m.group(2) + res

    for i, line in enumerate(lines):
        if FENCE.match(line):
            fenced = not fenced
            continue
        if fenced or "](" not in line:
            continue
        lines[i] = LINK.sub(sub, line)
    return "\n".join(lines), count


@dataclass
class LinkEdit:
    path: str
    count: int
    before: bytes
    after: bytes


class FileOps:
    def __init__(self, store: WikiStore, trash_dir: Path):
        self.store = store
        self.trash = trash_dir

    # --- 作成 ---
    def create(self, rel: str, kind: str, text: str = "") -> str:
        rel = check_name(rel)
        target = self.store.resolve(rel)
        if target.exists():
            raise Exists(rel)
        if kind == "dir":
            target.mkdir(parents=True)
            return rel
        if target.suffix.lower() not in TEXT_SUFFIXES:
            raise PathError(rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        with open(target, "x", encoding="utf-8") as f:
            f.write(text)
        return rel

    # --- 名前の変更・移動 ---
    def _notes(self) -> list[str]:
        out: list[str] = []
        root = self.store.root
        for dirpath, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if d not in self.store.excludes and not d.startswith(".")]
            base = Path(dirpath).relative_to(root).as_posix()
            for f in files:
                if f.lower().endswith(".md") and not f.startswith("."):
                    name = nfc(f)
                    out.append(name if base == "." else f"{nfc(base)}/{name}")
        return out

    def rename(self, old: str, new: str, links: bool = True) -> tuple[str, list[LinkEdit]]:
        """old を new に変える（フォルダーも可）。書き換えたリンクのノートと前後の本文を返す。"""
        old = old.strip("/")
        new = check_name(new)
        src = self.store.resolve(old)
        dst = self.store.resolve(new)
        if not src.exists() or not old:
            raise NotFound(old)
        if new == old:
            return new, []
        if _under(new, old):
            raise PathError(new)
        same_file = dst.exists() and os.path.samefile(src, dst)  # 大文字と小文字だけ変える（macOS・Windows）
        if dst.exists() and not same_file:
            raise Exists(new)
        notes = self._notes() if links else []
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.rename(src, dst)
        edits: list[LinkEdit] = []
        for note in notes:
            note_new = _moved(note, old, new)
            p = self.store.root / note_new
            try:
                data = p.read_bytes()
            except OSError:
                continue
            text = data.decode("utf-8", errors="replace")
            if "](" not in text:
                continue
            out, n = rewrite_links(text, note, note_new, old, new)
            if n:
                _write_text(p, out)
                edits.append(LinkEdit(note_new, n, data, out.encode("utf-8")))
        return new, edits

    # --- 削除（ゴミ箱） ---
    def delete(self, rel: str) -> dict:
        rel = rel.strip("/")
        src = self.store.resolve(rel)
        if not rel or not src.exists():
            raise NotFound(rel)
        item = {"id": f"{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}", "path": rel,
                "kind": "dir" if src.is_dir() else "file", "at": time.time()}
        box = self.trash / item["id"]
        box.mkdir(parents=True)
        shutil.move(str(src), str(box / "item"))
        (box / "meta.json").write_bytes(orjson.dumps(item))
        return item

    def restore(self, id: str) -> str:
        if not re.fullmatch(r"[\w-]+", id):
            raise NotFound(id)
        box = self.trash / id
        try:
            item = orjson.loads((box / "meta.json").read_bytes())
        except (OSError, ValueError):
            raise NotFound(id) from None
        dst = self.store.resolve(item["path"])
        if dst.exists():
            raise Exists(item["path"])
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(box / "item"), str(dst))
        shutil.rmtree(box, ignore_errors=True)
        return item["path"]

    def items(self) -> list[dict]:
        out = []
        if self.trash.is_dir():
            for box in self.trash.iterdir():
                try:
                    out.append(orjson.loads((box / "meta.json").read_bytes()))
                except (OSError, ValueError):
                    continue
        return sorted(out, key=lambda x: -x["at"])

    def prune(self, now: float | None = None) -> None:
        limit = (now or time.time()) - TRASH_DAYS * 86400
        for it in self.items():
            if it["at"] < limit:
                shutil.rmtree(self.trash / it["id"], ignore_errors=True)
