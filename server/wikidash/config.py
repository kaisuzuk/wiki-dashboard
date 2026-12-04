"""起動設定。コマンドライン引数 > 環境変数 > 既定値 の順で決める。"""

from __future__ import annotations

import argparse
import os
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
STATIC_DIR = REPO_ROOT / "web" / "static"

DEFAULT_PORT = 8765
HOST = "127.0.0.1"


@dataclass(frozen=True)
class Config:
    wiki_root: Path | None
    port: int
    static_dir: Path = STATIC_DIR
    host: str = HOST


def parse_args(argv: list[str] | None = None) -> Config:
    parser = argparse.ArgumentParser(prog="wikidash", description="Wiki ダッシュボード")
    parser.add_argument("--wiki", default=os.environ.get("WIKIDASH_WIKI"),
                        help="Wiki のフォルダ（環境変数 WIKIDASH_WIKI）")
    parser.add_argument("--port", type=int,
                        default=int(os.environ.get("WIKIDASH_PORT", DEFAULT_PORT)),
                        help=f"待ち受けポート（環境変数 WIKIDASH_PORT、既定 {DEFAULT_PORT}）")
    args = parser.parse_args(argv)

    wiki_root = None
    if args.wiki:
        wiki_root = Path(args.wiki).expanduser().resolve()
        if not wiki_root.is_dir():
            parser.error(f"Wiki のフォルダが見つからない: {wiki_root}")
    return Config(wiki_root=wiki_root, port=args.port)
