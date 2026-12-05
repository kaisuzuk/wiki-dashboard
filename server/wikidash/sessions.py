"""子セッション（F-02・F-04）。

子セッションは「リポジトリ（設定ファイルの [[repo]]）で、AI（Claude Code か Copilot CLI）と1つの作業をする場所」。
画面からはリポジトリと AI の id と作業名だけを受け取り、起動するコマンドは設定ファイルのターミナルの定義を使う。
一覧は状態フォルダーの sessions.json に残し、サーバーを起動し直しても並ぶ（AI のプロセスは起動し直す）。
"""

from __future__ import annotations

import re
import threading
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path

import orjson

from .config import Repo, TermProfile

PREFIX = "s-"  # 子セッションのターミナルの id
TITLE_MAX = 80


@dataclass
class Child:
    id: str
    repo: str
    agent: str
    title: str
    related: str | None  # 関連するタスク・案件（Wiki のパス）
    created: float

    @property
    def term_id(self) -> str:
        return PREFIX + self.id


class SessionStore:
    def __init__(self, path: Path, repos: tuple[Repo, ...], agents: tuple[TermProfile, ...]):
        self.path = path
        self.repos = {r.id: r for r in repos}
        self.agents = {a.id: a for a in agents}
        self._lock = threading.Lock()
        self.children: list[Child] = self._load()

    def _load(self) -> list[Child]:
        try:
            items = orjson.loads(self.path.read_bytes())
        except (FileNotFoundError, orjson.JSONDecodeError):
            return []
        out = []
        for it in items if isinstance(items, list) else []:
            try:
                out.append(Child(**{k: it.get(k) for k in Child.__dataclass_fields__}))
            except TypeError:
                continue
        return out

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_bytes(orjson.dumps([asdict(c) for c in self.children], option=orjson.OPT_INDENT_2))
        tmp.replace(self.path)

    def get(self, cid: str) -> Child | None:
        return next((c for c in self.children if c.id == cid), None)

    def profile(self, child: Child) -> TermProfile | None:
        """子セッションのターミナル：AI のコマンドを、作業フォルダーをリポジトリにして使う。"""
        agent, repo = self.agents.get(child.agent), self.repos.get(child.repo)
        if agent is None or repo is None:
            return None
        return TermProfile(child.term_id, agent.name, agent.command, repo.path)

    def create(self, repo: str, agent: str, title: str, related: str | None) -> Child:
        if repo not in self.repos:
            raise ValueError("unknown_repo")
        if agent not in self.agents:
            raise ValueError("unknown_agent")
        title = re.sub(r"\s+", " ", title).strip()[:TITLE_MAX] or self.repos[repo].name
        child = Child(uuid.uuid4().hex[:8], repo, agent, title, related or None, time.time())
        with self._lock:
            self.children.append(child)
            self._save()
        return child

    def remove(self, cid: str) -> Child | None:
        with self._lock:
            child = self.get(cid)
            if child is not None:
                self.children.remove(child)
                self._save()
        return child

    def describe(self) -> dict:
        return {
            "repos": [{"id": r.id, "name": r.name, "path": str(r.path), "exists": r.path.is_dir()} for r in self.repos.values()],
            "agents": [{"id": a.id, "name": a.name} for a in self.agents.values()],
            "children": [asdict(c) | {"term": c.term_id} for c in self.children],
        }
