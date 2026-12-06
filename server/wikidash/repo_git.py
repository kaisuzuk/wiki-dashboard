"""子セッションのリポジトリで、作業を始めたときから変わったファイルを見る（読むだけ）。

作業を始めたときの作業ツリー（コミットしていない変更・新しいファイルも含む）を tree にして覚え、
今の作業ツリーの tree と比べる。AI がコミットしても、この作業で変わったファイルとして出る。
tree はリポジトリの一時的なインデックスで作り、リポジトリのインデックス・ブランチ・作業ツリーは変えない。
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
TIMEOUT = 30


class RepoGitError(Exception):
    pass


def _git(repo: Path, *args: str, env: dict[str, str] | None = None) -> bytes:
    try:
        res = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, timeout=TIMEOUT,
                             env={**os.environ, "GIT_OPTIONAL_LOCKS": "0", **(env or {})})
    except (OSError, subprocess.TimeoutExpired) as e:
        raise RepoGitError(str(e)) from e
    if res.returncode != 0:
        raise RepoGitError(res.stderr.decode("utf-8", "replace").strip())
    return res.stdout


def is_repo(repo: Path) -> bool:
    try:
        return _git(repo, "rev-parse", "--is-inside-work-tree").strip() == b"true"
    except RepoGitError:
        return False


def snapshot(repo: Path) -> str:
    """今の作業ツリー（.gitignore で外したもの以外）を tree にする。"""
    index = Path(_git(repo, "rev-parse", "--git-path", "index").decode().strip())
    index = index if index.is_absolute() else repo / index
    with tempfile.TemporaryDirectory(prefix="wikidash-") as tmp:
        tmp_index = Path(tmp) / "index"
        if index.is_file():
            shutil.copyfile(index, tmp_index)  # ファイルの状態を使い回して速くする
        env = {"GIT_INDEX_FILE": str(tmp_index)}
        _git(repo, "add", "-A", env=env)
        return _git(repo, "write-tree", env=env).decode().strip()


def base_of(repo: Path, base: str | None) -> str:
    """比べる元。作業を始めたときの tree がなければ HEAD（コミットがなければ空）。"""
    if base:
        return base
    try:
        return _git(repo, "rev-parse", "HEAD^{tree}").decode().strip()
    except RepoGitError:
        return EMPTY_TREE


def changes(repo: Path, base: str) -> list[dict]:
    """base から今までに変わったファイル（path・kind・added・removed）。"""
    return diff_trees(repo, base, snapshot(repo))


def diff_trees(repo: Path, base: str, now: str, path: str | None = None) -> list[dict]:
    """2つの tree（かコミット）の間で変わったファイル（path・kind・added・removed）。"""
    limit = ["--", path] if path else []
    kinds = {"A": "added", "D": "deleted"}
    out: dict[str, dict] = {}
    parts = _git(repo, "diff-tree", "-r", "--no-renames", "--name-status", "-z", base, now, *limit).split(b"\0")
    for i in range(0, len(parts) - 1, 2):
        path = parts[i + 1].decode("utf-8", "replace")
        out[path] = {"path": path, "kind": kinds.get(parts[i].decode()[:1], "modified"), "added": 0, "removed": 0}
    for row in _git(repo, "diff-tree", "-r", "--no-renames", "--numstat", "-z", base, now, *limit).split(b"\0"):
        cols = row.split(b"\t")
        if len(cols) == 3 and cols[2].decode("utf-8", "replace") in out:
            item = out[cols[2].decode("utf-8", "replace")]
            item["added"] = int(cols[0]) if cols[0].isdigit() else 0
            item["removed"] = int(cols[1]) if cols[1].isdigit() else 0
    return sorted(out.values(), key=lambda c: c["path"])


def show(repo: Path, tree: str, path: str) -> str | None:
    """tree の中のファイルの本文。なければ None。"""
    try:
        return _git(repo, "cat-file", "blob", f"{tree}:{path}").decode("utf-8", "replace")
    except RepoGitError:
        return None


def log(repo: Path, path: str | None = None, limit: int = 50) -> list[dict]:
    """コミットの一覧（新しい順）。files は path・kind・added・removed。"""
    try:
        _git(repo, "rev-parse", "--verify", "-q", "HEAD")
    except RepoGitError:
        return []
    out = _git(repo, "-c", "core.quotepath=false", "log", f"-n{limit}", "--format=%x1e%H%x1f%ct%x1f%s",
               "--no-renames", "--numstat", "--summary", *(["--", path] if path else [])).decode("utf-8", "replace")
    commits = []
    for rec in out.split("\x1e")[1:]:
        head, _, rest = rec.partition("\n")
        sha, ct, subject = (head.split("\x1f") + ["", ""])[:3]
        files: dict[str, dict] = {}
        for line in rest.splitlines():
            cols = line.split("\t")
            if len(cols) == 3:
                files[cols[2]] = {"path": cols[2], "kind": "modified",
                                  "added": int(cols[0]) if cols[0].isdigit() else 0, "removed": int(cols[1]) if cols[1].isdigit() else 0}
                continue
            m = line.strip().split(" ", 3)  # " create mode 100644 path" / " delete mode 100644 path"
            if len(m) == 4 and m[1] == "mode" and m[3] in files:
                files[m[3]]["kind"] = {"create": "added", "delete": "deleted"}.get(m[0], "modified")
        commits.append({"sha": sha, "at": int(ct or 0), "message": subject, "files": list(files.values())})
    return commits


def parent_of(repo: Path, sha: str) -> str | None:
    try:
        return _git(repo, "rev-parse", "--verify", "-q", f"{sha}^").decode().strip() or None
    except RepoGitError:
        return None
