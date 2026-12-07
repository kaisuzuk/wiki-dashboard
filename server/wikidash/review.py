"""AI の変更の確認と切り戻し（F-06・AI の権限）。

AI はファイルをそのまま書き換え、応答が終わると、変わったファイルをここの「確認待ち」に入れる。
確認待ちは、ファイルごとに「AI が最初に書き換える前の内容」（base）を blob で持つ。
- 承認：確認待ちから外す（内容はそのまま）
- 元に戻す：base の内容に書き戻す（base がなければ AI が作ったファイルなので消す）
Daily（`1_daily/`）と自動で作り直すファイル（`_index.md` など）は確認なしで反映する。どのファイルも、Claude の応答の前の内容にはいつでも戻せる。

記録は `<履歴>/wikidash/review.json`（Wiki の外）。
"""

from __future__ import annotations

import fnmatch
import time
from pathlib import Path

import orjson

from .wiki.git import GitError, WikiGit

AUTO_APPROVE = ("1_daily/",)  # 確認なしで反映するフォルダー
AUTO_FILES = ("_index.md",)  # 自動で作り直すファイル（ファイル名か、Wiki からのパスのパターン）


def is_auto(path: str, patterns: tuple[str, ...] = AUTO_FILES) -> bool:
    """自動で作り直すファイル。変更の一覧と確認待ちには出さず、ほかのファイルのコミットに一緒に入れる。"""
    name = path.rsplit("/", 1)[-1]
    return any(fnmatch.fnmatchcase(name, p) or fnmatch.fnmatchcase(path, p) for p in patterns)


def needs_review(path: str, auto: tuple[str, ...] = AUTO_FILES) -> bool:
    return not path.startswith(AUTO_APPROVE) and not is_auto(path, auto)


class Review:
    def __init__(self, git: WikiGit, auto: tuple[str, ...] = AUTO_FILES):
        self.git = git
        self.auto = auto

    @property
    def _file(self) -> Path:
        return self.git.git_dir / "wikidash" / "review.json"

    def _load(self) -> dict[str, dict]:
        try:
            return orjson.loads(self._file.read_bytes())
        except (FileNotFoundError, orjson.JSONDecodeError):
            return {}

    def _save(self, items: dict[str, dict]) -> None:
        f = self.git._meta("review.json")
        tmp = f.with_suffix(".tmp")
        tmp.write_bytes(orjson.dumps(items, option=orjson.OPT_INDENT_2))
        tmp.replace(f)

    def _tree_blob(self, tree: str, path: str) -> str | None:
        out = self.git._git("rev-parse", "--verify", "-q", f"{tree}:{path}", check=False).strip()
        return out.decode() or None

    def _current(self, path: str) -> bytes | None:
        f = self.git.wiki / path
        return f.read_bytes() if f.is_file() else None

    def _blob_bytes(self, sha: str | None) -> bytes | None:
        return self.git._git("cat-file", "blob", sha) if sha else None

    # --- 記録 ---
    def add_turn(self, turn: dict) -> list[str]:
        """Claude の応答1件（claude.jsonl の記録）の変更を確認待ちに入れる。入れたパスを返す。"""
        added = []
        with self.git._lock:
            items = self._load()
            for f in turn.get("files", []):
                path = f["path"]
                if not needs_review(path, self.auto):
                    continue
                item = items.get(path)
                if item is None:
                    item = items[path] = {"base": self._tree_blob(turn["before"], path), "at": turn.get("end") or time.time(), "turns": []}
                item["updated"] = turn.get("end") or time.time()
                item["turns"] = (item["turns"] + [{"id": turn["id"], "prompt": turn.get("prompt", "")}])[-20:]
                added.append(path)
            if added:
                self._save(items)
        return added

    def items(self) -> list[dict]:
        """確認待ちの一覧（新しい順）。今の内容が base に戻っているものは外す。"""
        with self.git._lock:
            items = self._load()
            out, dropped = [], []
            for path, item in items.items():
                cur = self._current(path)
                base = self._blob_bytes(item.get("base"))
                if cur == base:
                    dropped.append(path)
                    continue
                kind = "added" if base is None else "deleted" if cur is None else "modified"
                a, d = self.git._numstat(item.get("base") or self.git.hash_blob(b""), self.git.hash_blob(cur or b""))
                out.append({"path": path, "kind": kind, "at": item.get("at"), "updated": item.get("updated", item.get("at")),
                            "prompts": [t.get("prompt", "") for t in item.get("turns", [])], "added": a, "removed": d})
            if dropped:
                for p in dropped:
                    items.pop(p, None)
                self._save(items)
        out.sort(key=lambda x: x["updated"] or 0, reverse=True)
        return out

    def base_text(self, path: str) -> tuple[bool, str | None]:
        """(確認待ちにあるか, AI が書き換える前の本文)"""
        item = self._load().get(path)
        if item is None:
            return False, None
        b = self._blob_bytes(item.get("base"))
        return True, b.decode("utf-8", "replace") if b is not None else None

    def approve(self, paths: list[str]) -> list[str]:
        with self.git._lock:
            items = self._load()
            done = [p for p in paths if items.pop(p, None) is not None]
            if done:
                self._save(items)
        return done

    # --- 元に戻す ---
    def restore_to(self, path: str) -> tuple[bytes | None, bool]:
        """確認待ちのファイルの、戻す先の内容。(内容, 確認待ちにあったか)"""
        item = self._load().get(path)
        if item is None:
            return None, False
        return self._blob_bytes(item.get("base")), True

    def claude_before(self, turn: dict, path: str) -> bytes | None:
        """Claude の応答の前の内容（なければ None＝その応答で作られた）。"""
        return self._blob_bytes(self._tree_blob(turn["before"], path))

    def forget(self, path: str) -> None:
        with self.git._lock:
            items = self._load()
            if items.pop(path, None) is not None:
                self._save(items)


__all__ = ["Review", "needs_review", "is_auto", "GitError"]
