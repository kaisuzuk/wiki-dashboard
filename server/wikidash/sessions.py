"""子セッション（F-02・F-04）。

子セッションは「リポジトリ（設定ファイルの [[repo]]）で、AI（Claude Code か Copilot CLI）と1つの作業をする場所」。
画面からはリポジトリと AI の id・作業名・関連・指示だけを受け取り、起動するコマンドは設定ファイルのターミナルの定義を使う。
一覧は状態フォルダーの sessions.json に残し、サーバーを起動し直しても並ぶ（AI のプロセスは起動し直す）。

引き継ぎ（F-01・F-03）：作るときに引き継ぎファイル（状態フォルダーの handoff/<id>.md）を書き、その本文を最初の指示として AI に渡す。
閉じるときは AI に報告を handoff/<id>-report.md に書かせ、親（Wiki）の AI にその報告を渡して Wiki に反映させる。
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
    prompt: str = ""  # 作るときに入れた指示
    state: str = "active"  # active / reporting（報告を待っている）
    outcome: str | None = None  # done / paused

    @property
    def term_id(self) -> str:
        return PREFIX + self.id


def _kind(command: tuple[str, ...]) -> str:
    name = Path(command[0]).name.lower()
    return "claude" if name.startswith("claude") else "copilot" if name.startswith("copilot") else ""


def prompt_args(command: tuple[str, ...], prompt: str) -> tuple[str, ...]:
    """最初の指示を渡す引数（Claude Code は位置引数、Copilot CLI は -i。コマンド名のすぐ後ろに置く）。ほかのコマンドには渡さない。"""
    kind = _kind(command)
    return (prompt,) if kind == "claude" else ("-i", prompt) if kind == "copilot" else ()


def dir_args(command: tuple[str, ...], folder: Path) -> tuple[str, ...]:
    """作業フォルダーの外で読み書きを許すフォルダー（引き継ぎと報告のファイル）。"""
    return ("--add-dir", str(folder)) if _kind(command) else ()


class SessionStore:
    def __init__(self, path: Path, repos: tuple[Repo, ...], agents: tuple[TermProfile, ...]):
        self.path = path
        self.handoff_dir = path.parent / "handoff"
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
                out.append(Child(**{k: it[k] for k in Child.__dataclass_fields__ if k in it}))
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
        # 引き継ぎファイルの置き場所を読み書きできるようにする
        return TermProfile(child.term_id, agent.name, (*agent.command, *dir_args(agent.command, self.handoff_dir)), repo.path)

    def handoff_path(self, child: Child) -> Path:
        return self.handoff_dir / f"{child.id}.md"

    def report_path(self, child: Child) -> Path:
        return self.handoff_dir / f"{child.id}-report.md"

    def write_handoff(self, child: Child, related_text: str | None) -> str:
        """引き継ぎファイルを書き、その本文（最初の指示）を返す。"""
        repo = self.repos[child.repo]
        lines = [
            f"# 引き継ぎ：{child.title}",
            "",
            "ダッシュボードの親セッション（Wiki）から、この作業を任されました。",
            "",
            f"- 作業名: {child.title}",
            f"- リポジトリ: {repo.name}（{repo.path}）",
            f"- 関連するタスク: {child.related or 'なし'}",
            "",
        ]
        if child.prompt.strip():
            lines += ["## 指示", "", child.prompt.strip(), ""]
        if related_text:
            lines += ["## 関連するタスクのノート（Wiki から写したもの）", "", "```markdown", related_text.strip()[:6000], "```", ""]
        lines += [
            "## 決まり",
            "",
            "- 作業はこのリポジトリの中だけで行う。Wiki は編集しない（Wiki への反映は、報告を受けた親が行う）。",
            "- 個人情報・認証情報は扱わない。コミットと push は頼まれたときだけ。",
            "- 終わりの合図（「この作業を完了します」「中断します」）を受けたら、報告を指定のファイルに書く。",
            "",
            "まずリポジトリの様子を確かめ、進め方を短く示してから作業を始めてください。",
        ]
        text = "\n".join(lines) + "\n"
        self.handoff_dir.mkdir(parents=True, exist_ok=True)
        self.handoff_path(child).write_text(text, encoding="utf-8")
        return text

    def report_request(self, child: Child) -> str:
        what = "完了" if child.outcome == "done" else "中断"
        return (f"この作業を{what}します。作業の報告を Markdown で {self.report_path(child)} に書いてください。"
                "見出しは「## 結果」「## 変更したファイル」「## 残課題」「## 次にやること」。書いたら、それ以上の作業はしないでください。")

    def set_state(self, child: Child, state: str, outcome: str | None = None) -> None:
        with self._lock:
            child.state = state
            if outcome is not None:
                child.outcome = outcome
            self._save()

    def create(self, repo: str, agent: str, title: str, related: str | None, prompt: str = "") -> Child:
        if repo not in self.repos:
            raise ValueError("unknown_repo")
        if agent not in self.agents:
            raise ValueError("unknown_agent")
        title = re.sub(r"\s+", " ", title).strip()[:TITLE_MAX] or self.repos[repo].name
        child = Child(uuid.uuid4().hex[:8], repo, agent, title, related or None, time.time(), prompt.strip()[:4000])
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
