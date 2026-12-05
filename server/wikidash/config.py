"""設定。config.toml を読み、コマンドライン引数で上書きする。"""

from __future__ import annotations

import argparse
import os
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from .credits import CreditSource, default_sources, demo_sources

REPO_ROOT = Path(__file__).resolve().parents[2]
STATIC_DIR = REPO_ROOT / "web" / "static"
DEFAULT_CONFIG = Path(os.environ.get("WIKIDASH_CONFIG", "~/.config/wikidash/config.toml")).expanduser()

# Wiki の中で扱わないフォルダーとファイル
DEFAULT_EXCLUDES = ("0_inbox", "99_secrets", ".git", ".obsidian", ".trash", "node_modules")


@dataclass(frozen=True)
class MirrorConfig:
    target: Path | None = None
    delay_seconds: float = 180.0


@dataclass(frozen=True)
class TermProfile:
    """ターミナルのタブ1つ。起動するコマンドは設定ファイルでだけ決める。"""

    id: str
    name: str
    command: tuple[str, ...]
    cwd: Path | None = None


@dataclass(frozen=True)
class Repo:
    """子セッションで作業するリポジトリ。設定ファイルの [[repo]] で決める。"""

    id: str
    name: str
    path: Path


def default_terminals(wiki: Path) -> tuple[TermProfile, ...]:
    return (
        TermProfile("claude", "Claude Code", ("claude",), wiki),
        TermProfile("copilot", "Copilot CLI", ("copilot",), wiki),
    )


@dataclass(frozen=True)
class Config:
    wiki_root: Path
    port: int = 8765
    host: str = "127.0.0.1"
    static_dir: Path = STATIC_DIR
    excludes: tuple[str, ...] = DEFAULT_EXCLUDES
    mirror: MirrorConfig = field(default_factory=MirrorConfig)
    poll: bool = False  # ファイル監視を定期確認にする（Windows 側のフォルダー向け）
    outlook_demo: bool = False  # Outlook の代わりに架空の予定を使う（トークンなしで試す）
    terminals: tuple[TermProfile, ...] | None = None  # None のときは Claude Code と Copilot CLI
    git_dir: Path | None = None  # Wiki の Git 履歴の場所（Wiki の外）。None のときは自動で決める
    claude_hooks: bool = True  # ダッシュボードのターミナルの Claude Code に、応答ごとの編集記録のフックを付ける
    credits: tuple[CreditSource, ...] = field(default_factory=default_sources)  # クレジット使用量の取り方
    repos: tuple[Repo, ...] = ()  # 子セッションで作業するリポジトリ
    copilot_hooks: bool = False  # Copilot CLI のユーザー設定（~/.copilot/hooks）に、応答ごとの編集記録のフックを置く

    def term_profiles(self) -> tuple[TermProfile, ...]:
        return self.terminals if self.terminals is not None else default_terminals(self.wiki_root)


def _path(value: str | None) -> Path | None:
    return Path(value).expanduser().resolve() if value else None


def _terminals(items: list, wiki: Path) -> tuple[TermProfile, ...] | None:
    if not items:
        return None
    out: list[TermProfile] = []
    for i, t in enumerate(items):
        cmd = t.get("command")
        if isinstance(cmd, str):
            cmd = [cmd]
        if not cmd or not all(isinstance(c, str) and c for c in cmd):
            raise SystemExit(f"設定ファイルの [[terminal]] {i + 1}番目に command がない")
        name = str(t.get("name") or Path(cmd[0]).name)
        tid = str(t.get("id") or re.sub(r"[^a-z0-9]+", "-", Path(cmd[0]).name.lower()).strip("-") or f"t{i + 1}")
        if any(p.id == tid for p in out):
            tid = f"{tid}-{i + 1}"
        exe = str(Path(cmd[0]).expanduser()) if cmd[0].startswith("~") else cmd[0]
        out.append(TermProfile(tid, name, (exe, *cmd[1:]), _path(t.get("cwd")) or wiki))
    return tuple(out)


def _repos(items: list) -> tuple[Repo, ...]:
    out: list[Repo] = []
    for i, r in enumerate(items):
        path = _path(r.get("path"))
        if path is None:
            raise SystemExit(f"設定ファイルの [[repo]] {i + 1}番目に path がない")
        name = str(r.get("name") or path.name)
        rid = str(r.get("id") or re.sub(r"[^A-Za-z0-9_.-]+", "-", name).strip("-").lower() or f"r{i + 1}")
        if any(x.id == rid for x in out):
            rid = f"{rid}-{i + 1}"
        out.append(Repo(rid, name, path))
    return tuple(out)


def _credits(items: list) -> tuple[CreditSource, ...]:
    """[[credit]]：書いたサービスだけ取り方を差し替え、書かなかったものは未設定のまま並べる。"""
    out = {s.id: s for s in default_sources()}
    for i, c in enumerate(items):
        cid = str(c.get("id") or "").strip()
        if not cid:
            raise SystemExit(f"設定ファイルの [[credit]] {i + 1}番目に id がない")
        name = str(c.get("name") or (out[cid].name if cid in out else cid))
        cmd = c.get("command")
        if isinstance(cmd, str):
            cmd = [cmd]
        if cmd:
            if not all(isinstance(x, str) and x for x in cmd):
                raise SystemExit(f"設定ファイルの [[credit]] {cid} の command が読めない")
            exe = str(Path(cmd[0]).expanduser()) if cmd[0].startswith("~") else cmd[0]
            out[cid] = CreditSource(cid, name, "command", command=(exe, *cmd[1:]))
        elif c.get("file"):
            out[cid] = CreditSource(cid, name, "file", file=_path(str(c["file"])))
        elif c.get("demo"):
            out[cid] = CreditSource(cid, name, "demo")
        else:
            out[cid] = CreditSource(cid, name)
    return tuple(out.values())


def load(argv: list[str] | None = None) -> Config:
    parser = argparse.ArgumentParser(prog="wikidash", description="Wiki ダッシュボード")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="設定ファイル")
    parser.add_argument("--wiki", help="Wiki のフォルダー（設定ファイルより優先）")
    parser.add_argument("--port", type=int, help="待ち受けポート")
    parser.add_argument("--outlook-demo", action="store_true", help="Outlook の代わりに架空の予定を使う")
    parser.add_argument("--credits-demo", action="store_true", help="クレジット使用量に架空の値を使う")
    args = parser.parse_args(argv)

    data: dict = {}
    if args.config.is_file():
        data = tomllib.loads(args.config.read_text(encoding="utf-8"))

    wiki = _path(args.wiki or data.get("wiki", {}).get("root"))
    if wiki is None or not wiki.is_dir():
        parser.error(f"Wiki のフォルダーが見つからない: {wiki}（--wiki か設定ファイルの [wiki] root で指定する）")

    server = data.get("server", {})
    mirror = data.get("mirror", {})
    return Config(
        wiki_root=wiki,
        port=args.port or int(server.get("port", 8765)),
        excludes=tuple(data.get("wiki", {}).get("excludes", DEFAULT_EXCLUDES)),
        mirror=MirrorConfig(
            target=_path(mirror.get("target")),
            delay_seconds=float(mirror.get("delay_seconds", 180)),
        ),
        poll=bool(data.get("wiki", {}).get("poll", str(wiki).startswith("/mnt/"))),
        outlook_demo=args.outlook_demo or bool(data.get("outlook", {}).get("demo", False)),
        terminals=_terminals(data.get("terminal", []), wiki),
        git_dir=_path(data.get("git", {}).get("dir")),
        claude_hooks=bool(data.get("git", {}).get("claude_hooks", True)),
        credits=demo_sources() if args.credits_demo else _credits(data.get("credit", [])),
        repos=_repos(data.get("repo", [])),
        copilot_hooks=bool(data.get("git", {}).get("copilot_hooks", True)),
    )
