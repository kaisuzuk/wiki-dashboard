"""Wiki の Git 履歴（F-11・F-42）。

履歴は Wiki の外のフォルダー（--git-dir）に置き、作業ツリーに Wiki を指定して git を呼ぶ。
Wiki の中には .git を作らない（OneDrive に写らないようにする）。

- 変更一覧とコミット：HEAD と Wiki の今の内容を比べる。コミットは選んだファイルだけを入れる
- 保存履歴：画面から保存するたびに、保存前と保存後の内容を blob として残し、saves.jsonl に書く
- Claude の編集：Claude Code の応答の始まりと終わりに Wiki 全体の tree を取り、変わったファイルを claude.jsonl に書く
  （tree は履歴のインデックスとは別のインデックスファイルで作るので、コミットの選択には影響しない）
"""

from __future__ import annotations

import os
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

import orjson

from .store import nfc

LOG_KEEP = 1000  # 保存履歴と Claude の編集の記録を残す件数
IDENTITY = ("wikidash", "wikidash@localhost")


class GitError(RuntimeError):
    pass


@dataclass(frozen=True)
class Change:
    path: str
    kind: str  # added | modified | deleted

    def as_dict(self) -> dict:
        return {"path": self.path, "kind": self.kind}


def _kind(code: str) -> str:
    if code in ("??", "A") or "A" in code:
        return "added"
    if "D" in code:
        return "deleted"
    return "modified"


class WikiGit:
    def __init__(self, wiki: Path, git_dir: Path, excludes: tuple[str, ...] = (), visible=None):
        self.wiki = wiki.resolve()
        self.git_dir = git_dir.expanduser().resolve()
        self.excludes = excludes
        self.visible = visible or (lambda p: True)
        self._lock = threading.RLock()
        self._identity: tuple[str, str] | None | bool = False  # False は未確認

    # --- 下回り ---
    @property
    def exists(self) -> bool:
        return (self.git_dir / "HEAD").is_file()

    def _git(self, *args: str, input: bytes | None = None, index: Path | None = None, check: bool = True) -> bytes:
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
        env.pop("GIT_INDEX_FILE", None)
        if index is not None:
            env["GIT_INDEX_FILE"] = str(index)
        cmd = ["git", f"--git-dir={self.git_dir}", f"--work-tree={self.wiki}", "--literal-pathspecs",
               "-c", "core.quotepath=false", "-c", "core.precomposeunicode=true", *args]
        r = subprocess.run(cmd, input=input, capture_output=True, env=env, cwd=self.wiki)
        if check and r.returncode != 0:
            raise GitError(r.stderr.decode("utf-8", "replace").strip() or f"git {args[0]} failed")
        return r.stdout

    def _has_head(self) -> bool:
        return self._git("rev-parse", "--verify", "-q", "HEAD", check=False).strip() != b""

    def _meta(self, name: str) -> Path:
        d = self.git_dir / "wikidash"
        d.mkdir(exist_ok=True)
        return d / name

    def _write_excludes(self) -> None:
        lines = ["# wikidash が書く。設定ファイルの [wiki] excludes と同じ", ".*", "*.tmp"]
        lines += [f"/{e.strip('/')}/" for e in self.excludes if not e.startswith(".")]
        info = self.git_dir / "info"
        info.mkdir(exist_ok=True)
        (info / "exclude").write_text("\n".join(lines) + "\n", encoding="utf-8")

    def init(self) -> None:
        """履歴を始める。すでにあれば設定だけそろえる。"""
        with self._lock:
            if not self.exists:
                self.git_dir.parent.mkdir(parents=True, exist_ok=True)
                subprocess.run(["git", "init", "-q", "--bare", str(self.git_dir)], check=True, capture_output=True)
                self._git("config", "core.bare", "false")
                self._git("config", "gc.pruneExpire", "never")  # 保存履歴の blob を消さない
                self._git("config", "commit.gpgsign", "false")
            self._write_excludes()

    def _ident_args(self) -> list[str]:
        if self._identity is False:
            name = self._git("config", "user.name", check=False).strip()
            email = self._git("config", "user.email", check=False).strip()
            self._identity = None if name and email else IDENTITY
        if self._identity:
            return ["-c", f"user.name={self._identity[0]}", "-c", f"user.email={self._identity[1]}"]
        return []

    # --- 変更一覧とコミット ---
    def status(self) -> list[Change]:
        out = self._git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames")
        changes = []
        for item in out.split(b"\0"):
            if len(item) < 4:
                continue
            code, path = item[:2].decode().strip(), nfc(item[3:].decode("utf-8", "replace"))
            if self.visible(path):
                changes.append(Change(path, _kind(code)))
        changes.sort(key=lambda c: c.path)
        return changes

    def commit(self, paths: list[str], message: str) -> str:
        with self._lock:
            if self._has_head():
                self._git("read-tree", "HEAD")
            else:
                self._git("read-tree", "--empty")
            if paths:
                self._git("add", "-A", "--", *paths)
            if not self._git("diff", "--cached", "--name-only").strip():
                raise GitError("nothing_to_commit")
            self._git(*self._ident_args(), "commit", "-q", "--no-verify", "-m", message)
            return self._git("rev-parse", "HEAD").decode().strip()

    def show(self, rev: str, path: str) -> str | None:
        """rev の時点の path の内容。なければ None。"""
        try:
            return self._git("cat-file", "blob", f"{rev}:{path}").decode("utf-8", "replace")
        except GitError:
            return None

    def blob(self, sha: str | None) -> str | None:
        if not sha:
            return None
        return self._git("cat-file", "blob", sha).decode("utf-8", "replace")

    def log(self, path: str | None = None, limit: int = 50) -> list[dict]:
        if not self._has_head():
            return []
        args = ["log", f"-n{limit}", "--format=%x1e%H%x1f%ct%x1f%s", "--name-status", "--no-renames", "-z"]
        if path:
            args += ["--", path]
        out = self._git(*args).decode("utf-8", "replace")
        commits = []
        for rec in out.split("\x1e")[1:]:
            head, _, rest = rec.partition("\0")
            sha, ct, subject = (head.split("\x1f") + ["", ""])[:3]
            parts = [p for p in rest.strip("\0\n").split("\0") if p != ""]
            files = []
            for i in range(0, len(parts) - 1, 2):
                files.append({"path": nfc(parts[i + 1].strip("\n")), "kind": _kind(parts[i].strip())})
            commits.append({"sha": sha, "at": int(ct or 0), "message": subject, "files": files})
        return commits

    def parent_of(self, sha: str) -> str | None:
        r = self._git("rev-parse", "--verify", "-q", f"{sha}^", check=False).strip()
        return r.decode() or None

    # --- 保存履歴と Claude の編集 ---
    def hash_blob(self, data: bytes) -> str:
        return self._git("hash-object", "-w", "--stdin", input=data).decode().strip()

    def snapshot(self) -> str:
        """Wiki 全体の今の内容を tree として残す（コミットとは別のインデックスを使う）。"""
        with self._lock:
            index = self._meta("snapshot.index")
            self._git("add", "-A", index=index)
            return self._git("write-tree", index=index).decode().strip()

    def tree_changes(self, a: str, b: str) -> list[Change]:
        out = self._git("diff-tree", "-r", "-z", "--no-renames", "--name-status", a, b).decode("utf-8", "replace")
        parts = [p for p in out.split("\0") if p]
        return [Change(nfc(parts[i + 1]), _kind(parts[i])) for i in range(0, len(parts) - 1, 2)
                if self.visible(nfc(parts[i + 1]))]

    def append(self, name: str, record: dict) -> None:
        with self._lock:
            f = self._meta(name)
            with f.open("ab") as fh:
                fh.write(orjson.dumps(record) + b"\n")
            if f.stat().st_size > 2 * 1024 * 1024:  # 古いものから捨てる
                lines = f.read_bytes().splitlines()[-LOG_KEEP:]
                f.write_bytes(b"\n".join(lines) + b"\n")

    def records(self, name: str, limit: int = 200) -> list[dict]:
        f = self.git_dir / "wikidash" / name
        if not f.is_file():
            return []
        out = []
        for line in reversed(f.read_bytes().splitlines()):
            try:
                out.append(orjson.loads(line))
            except orjson.JSONDecodeError:
                continue
            if len(out) >= limit:
                break
        return out

    def record_save(self, path: str, before: bytes | None, after: bytes, merge: float = 0) -> dict:
        """保存の前後を残す。同じファイルを続けて保存したとき（前の記録の後が今回の前）は、
        前の記録の最初の保存から merge 秒以内なら、後と時刻を書き換えて1件にまとめる（自動保存で記録が増えすぎないように）。
        まとめた記録の since は最初の保存の時刻。"""
        before_h = self.hash_blob(before) if before is not None else None
        rec = {"id": uuid.uuid4().hex[:12], "at": time.time(), "path": path, "before": before_h, "after": self.hash_blob(after)}
        with self._lock:
            if merge > 0 and (last := self._last_record("saves.jsonl")):
                prev, offset = last
                first = prev.get("since", prev.get("at", 0))
                if prev.get("path") == path and prev.get("after") == before_h and rec["at"] - first <= merge:
                    rec = {**prev, "after": rec["after"], "at": rec["at"], "since": first}
                    f = self._meta("saves.jsonl")
                    with f.open("r+b") as fh:
                        fh.truncate(offset)
                    if rec["before"] == rec["after"]:  # 元の内容に戻ったら記録は要らない
                        return rec
                    self.append("saves.jsonl", rec)
                    return rec
            self.append("saves.jsonl", rec)
        return rec

    def _last_record(self, name: str) -> tuple[dict, int] | None:
        """最後の1行と、その行の始まりの位置。"""
        f = self.git_dir / "wikidash" / name
        if not f.is_file():
            return None
        size = f.stat().st_size
        with f.open("rb") as fh:
            start = max(0, size - 65536)
            fh.seek(start)
            tail = fh.read()
        body = tail.rstrip(b"\n")
        if not body:
            return None
        cut = body.rfind(b"\n")
        if cut < 0 and start > 0:
            return None
        try:
            return orjson.loads(body[cut + 1:]), start + cut + 1
        except orjson.JSONDecodeError:
            return None

    # --- ファイルごとの履歴 ---
    EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

    def _numstat(self, *args: str) -> tuple[int, int]:
        out = self._git("diff", "--numstat", "--no-renames", *args, check=False).decode("utf-8", "replace")
        add = rem = 0
        for line in out.splitlines():
            a, r, *_ = (line.split("\t") + ["0", "0"])
            add += int(a) if a.isdigit() else 0
            rem += int(r) if r.isdigit() else 0
        return add, rem

    def _blob_stat(self, before: str | None, after: str | None) -> tuple[int, int]:
        empty = self.hash_blob(b"")
        return self._numstat(before or empty, after or empty)

    def file_history(self, path: str, limit: int = 60) -> dict:
        """1つのファイルの、コミットしていない変更・保存・Claude の編集・コミットを新しい順に並べる（行数の＋−つき）。"""
        entries: list[dict] = []
        for r in self.records("saves.jsonl", 2000):
            if r.get("path") == path:
                a, d = self._blob_stat(r.get("before"), r.get("after"))
                entries.append({"type": "save", "id": r["id"], "at": r["at"], "added": a, "removed": d})
            if sum(e["type"] == "save" for e in entries) >= limit:
                break
        for r in self.records("claude.jsonl", 500):
            if any(f.get("path") == path for f in r.get("files", [])):
                a, d = self._numstat(r["before"], r["after"], "--", path)
                entries.append({"type": "claude", "id": r["id"], "at": r["at"], "end": r.get("end"), "prompt": r.get("prompt", ""),
                                "added": a, "removed": d})
        for c in self.log(path, limit):
            parent = self.parent_of(c["sha"]) or self.EMPTY_TREE
            a, d = self._numstat(parent, c["sha"], "--", path)
            entries.append({"type": "commit", "sha": c["sha"], "at": c["at"], "message": c["message"], "added": a, "removed": d})
        entries.sort(key=lambda e: e["at"], reverse=True)
        head = None
        if self._has_head():
            tracked = self._git("ls-files", "--", path).strip() != b""
            if tracked:
                a, d = self._numstat("HEAD", "--", path)
            else:
                f = self.wiki / path
                a, d = (len(f.read_bytes().splitlines()), 0) if f.is_file() else (0, 0)
            if a or d:
                head = {"added": a, "removed": d}
        return {"head": head, "entries": entries[:limit * 2]}
