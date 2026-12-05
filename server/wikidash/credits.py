"""AI のクレジット使用量（ステータスバー）。

使用量は公開されていない API から取るため、取り方は差し替えられるようにしておく。
取り方（source）は設定ファイルの [[credit]] で決める。

- command：コマンドを実行し、標準出力の JSON を読む
- file：JSON ファイルを読む（ほかの仕組みが書き出したもの）
- demo：架空の値（--credits-demo）
- なし：「取得不可（取り方が未設定）」

JSON から読むのは数値と日時だけ（`percent`・`used`・`limit`・`unit`・`resets`）。
取得に失敗しても例外は外に出さず、「取得不可」と理由の種類だけを返す。
コマンドの出力・応答の本文・トークンは保存せず、画面にもログにも出さない。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import math
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from pathlib import Path

log = logging.getLogger(__name__)

REFRESH_SECONDS = 600
TIMEOUT_SECONDS = 20
MAX_OUTPUT = 64 * 1024

# 取得できなかった理由（画面に出すのはこの言葉だけ）
REASONS = {
    "unset": "取り方が設定されていません",
    "not_found": "コマンドかファイルが見つかりません",
    "failed": "コマンドが失敗しました",
    "timeout": "時間内に返ってきませんでした",
    "format": "結果の形式が読めません",
    "error": "取得中にエラーが起きました",
    "demo": "デモのため取得不可にしています",
}


class Unavailable(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason if reason in REASONS else "error"


@dataclass(frozen=True)
class CreditSource:
    """1つのサービスの取り方。設定ファイルの [[credit]] 1つ分。"""

    id: str
    name: str
    kind: str = "none"  # command / file / demo / none
    command: tuple[str, ...] = ()
    file: Path | None = None


def default_sources() -> tuple[CreditSource, ...]:
    return (CreditSource("claude", "Claude"), CreditSource("copilot", "Copilot"))


def demo_sources() -> tuple[CreditSource, ...]:
    # 取れたときと取れないときの両方を見られるように、Copilot は取得不可にする
    return (CreditSource("claude", "Claude", "demo"), CreditSource("copilot", "Copilot", "demo"))


@dataclass(frozen=True)
class Usage:
    percent: float | None = None  # 使った割合（0〜100）
    used: float | None = None
    limit: float | None = None
    unit: str | None = None
    resets: str | None = None  # 次にリセットされる日時（文字列のまま）


def _num(v) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v) if math.isfinite(v) else None


def parse_usage(text: str) -> Usage:
    """JSON から数値と日時だけを取り出す。読めなければ Unavailable("format")。"""
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        raise Unavailable("format") from None
    if not isinstance(data, dict):
        raise Unavailable("format")
    used, limit, percent = _num(data.get("used")), _num(data.get("limit")), _num(data.get("percent"))
    if percent is None and used is not None and limit:
        percent = used / limit * 100
    if percent is None and used is None:
        raise Unavailable("format")
    unit = data.get("unit")
    resets = data.get("resets")
    return Usage(
        percent=None if percent is None else round(max(0.0, percent), 1),
        used=used,
        limit=limit,
        unit=unit[:8] if isinstance(unit, str) else None,
        resets=resets[:32] if isinstance(resets, str) else None,
    )


async def run_command(argv: tuple[str, ...]) -> str:
    try:
        proc = await asyncio.create_subprocess_exec(
            *argv, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
    except (FileNotFoundError, PermissionError, NotADirectoryError):
        raise Unavailable("not_found") from None
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        with contextlib.suppress(Exception):
            await proc.wait()
        raise Unavailable("timeout") from None
    if proc.returncode != 0:
        raise Unavailable("failed")
    return out[:MAX_OUTPUT].decode("utf-8", "replace")


def _read_file(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")[:MAX_OUTPUT]
    except (FileNotFoundError, NotADirectoryError):
        raise Unavailable("not_found") from None


async def fetch(source: CreditSource) -> Usage:
    if source.kind == "command" and source.command:
        return parse_usage(await run_command(source.command))
    if source.kind == "file" and source.file:
        return parse_usage(await asyncio.to_thread(_read_file, source.file))
    if source.kind == "demo":
        if source.id == "claude":
            return Usage(percent=42.0, used=42, limit=100, unit="%", resets="2026-12-31")
        raise Unavailable("demo")
    raise Unavailable("unset")


Fetch = Callable[[CreditSource], Awaitable[Usage]]


class Credits:
    """各サービスの最後の結果をメモリに持ち、10分ごとに取り直す。"""

    def __init__(self, sources: tuple[CreditSource, ...], notify: Callable[[dict], None], fetcher: Fetch = fetch):
        self._sources = sources
        self._notify = notify
        self._fetch = fetcher
        self._results: dict[str, dict] = {s.id: {"ok": False, "reason": None} for s in sources}
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    def status(self) -> dict:
        items = []
        for s in self._sources:
            r = self._results[s.id]
            reason = r.get("reason")
            items.append({
                "id": s.id,
                "name": s.name,
                "ok": r["ok"],
                "usage": r.get("usage"),
                "at": r.get("at"),
                "reason": REASONS.get(reason) if reason else None,
                "configured": s.kind != "none",
            })
        return {"items": items}

    async def _one(self, s: CreditSource) -> None:
        try:
            usage = await self._fetch(s)
        except Unavailable as e:
            self._results[s.id] = {**self._results[s.id], "ok": False, "reason": e.reason}
        except Exception as e:  # どんな失敗もほかの機能に影響させない。中身はログに出さない
            log.warning("%s のクレジット使用量を取れなかった: %s", s.name, type(e).__name__)
            self._results[s.id] = {**self._results[s.id], "ok": False, "reason": "error"}
        else:
            self._results[s.id] = {"ok": True, "usage": asdict(usage), "at": time.time(), "reason": None}

    async def refresh(self) -> dict:
        async with self._lock:
            await asyncio.gather(*(self._one(s) for s in self._sources))
        st = self.status()
        self._notify({"type": "credits", **st})
        return st

    def start(self) -> None:
        async def loop() -> None:
            while True:
                await self.refresh()
                await asyncio.sleep(REFRESH_SECONDS)

        self._task = asyncio.create_task(loop())

    async def close(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
