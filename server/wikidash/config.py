"""設定。config.toml を読み、コマンドライン引数で上書きする。"""

from __future__ import annotations

import argparse
import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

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
class Config:
    wiki_root: Path
    port: int = 8765
    host: str = "127.0.0.1"
    static_dir: Path = STATIC_DIR
    excludes: tuple[str, ...] = DEFAULT_EXCLUDES
    mirror: MirrorConfig = field(default_factory=MirrorConfig)
    poll: bool = False  # ファイル監視を定期確認にする（Windows 側のフォルダー向け）
    outlook_demo: bool = False  # Outlook の代わりに架空の予定を使う（トークンなしで試す）


def _path(value: str | None) -> Path | None:
    return Path(value).expanduser().resolve() if value else None


def load(argv: list[str] | None = None) -> Config:
    parser = argparse.ArgumentParser(prog="wikidash", description="Wiki ダッシュボード")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="設定ファイル")
    parser.add_argument("--wiki", help="Wiki のフォルダー（設定ファイルより優先）")
    parser.add_argument("--port", type=int, help="待ち受けポート")
    parser.add_argument("--outlook-demo", action="store_true", help="Outlook の代わりに架空の予定を使う")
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
    )
