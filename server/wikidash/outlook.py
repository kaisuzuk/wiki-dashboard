"""Outlook の予定の取り込み（Microsoft Graph の /me/calendarView）。

アクセストークンは画面から受け取り、このプロセスのメモリにだけ持つ。ファイル・ログ・Wiki には書かない。
取り込んだ予定は Daily の「## 予定」節に `- HH:MM〜HH:MM タイトル （Outlook）` で書き写す。
Teams のリンクは画面に返すだけで、Wiki には書かない（OneDrive に写るため）。
"""

from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import json
import logging
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass

log = logging.getLogger(__name__)

GRAPH = "https://graph.microsoft.com/v1.0"
MARK = "（Outlook）"
PLAN_HEADING = "## 予定"
REFRESH_SECONDS = 600
_TIMED = re.compile(r"^\s*[-*+] (?:\[[ xX]\] )?(\d{1,2})[:：](\d{2})")


@dataclass(frozen=True)
class Event:
    start: str  # HH:MM（このPCの時刻）
    end: str
    title: str
    teams: str | None = None


class Expired(Exception):
    """トークンの期限切れ、または無効なトークン。"""


Fetcher = Callable[[str, dt.date], Awaitable[list[Event]]]


# --- Graph ---

def _local(value: dict) -> dt.datetime:
    """Graph の dateTimeTimeZone（UTC で受け取る）を、このPCの時刻にする。"""
    text = value["dateTime"]
    head, _, frac = text.partition(".")
    stamp = dt.datetime.fromisoformat(f"{head}.{frac[:6]}" if frac else head)
    if value.get("timeZone", "UTC") == "UTC":
        stamp = stamp.replace(tzinfo=dt.timezone.utc)
    return stamp.astimezone() if stamp.tzinfo else stamp


def parse_events(payload: dict, day: dt.date) -> list[Event]:
    out: list[Event] = []
    for item in payload.get("value", []):
        if item.get("isCancelled") or item.get("isAllDay"):
            continue
        start, end = _local(item["start"]), _local(item["end"])
        if start.date() > day or end.date() < day:
            continue
        s = start.strftime("%H:%M") if start.date() == day else "00:00"
        e = end.strftime("%H:%M") if end.date() == day else "23:59"
        title = " ".join((item.get("subject") or "（件名なし）").split())
        teams = (item.get("onlineMeeting") or {}).get("joinUrl")
        out.append(Event(s, e, title, teams if isinstance(teams, str) and teams.startswith("https://") else None))
    return sorted(out, key=lambda x: (x.start, x.end))


async def graph_fetch(token: str, day: dt.date) -> list[Event]:
    start = dt.datetime.combine(day, dt.time()).astimezone()
    end = start + dt.timedelta(days=1)
    query = urllib.parse.urlencode({
        "startDateTime": start.isoformat(),
        "endDateTime": end.isoformat(),
        "$select": "subject,start,end,isAllDay,isCancelled,onlineMeeting",
        "$orderby": "start/dateTime",
        "$top": "100",
    })
    req = urllib.request.Request(f"{GRAPH}/me/calendarView?{query}", headers={
        "Authorization": f"Bearer {token}",
        "Prefer": 'outlook.timezone="UTC"',
        "Accept": "application/json",
    })

    def call() -> dict:
        try:
            with urllib.request.urlopen(req, timeout=15) as res:
                return json.loads(res.read())
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise Expired() from None
            raise RuntimeError(f"Graph が {e.code} を返した") from None

    return parse_events(await asyncio.to_thread(call), day)


async def demo_fetch(_token: str, day: dt.date) -> list[Event]:
    """--outlook-demo のときの架空の予定（トークンなしで試すため）。"""
    return [
        Event("09:00", "09:30", "定例会議（デモ）", "https://teams.microsoft.com/l/meetup-join/demo"),
        Event("13:00", "14:00", "設計レビュー（デモ）", "https://teams.microsoft.com/l/meetup-join/demo"),
        Event("16:00", "16:30", "進捗確認（デモ）", None),
    ]


# --- Daily への書き写し ---

def merge_plan(text: str, events: list[Event]) -> str:
    """「## 予定」節の（Outlook）の行だけを入れ替え、時刻のある行を時刻順に並べる。手で書いた行は残す。"""
    lines = text.split("\n")
    try:
        start = next(i for i, l in enumerate(lines) if l.strip() == PLAN_HEADING)
    except StopIteration:
        # 「## 予定」がなければ、最初の「## 」の前（なければ最後）に作る
        at = next((i for i, l in enumerate(lines) if l.startswith("## ")), len(lines))
        lines[at:at] = [PLAN_HEADING, ""]
        start = at
    end = start + 1
    while end < len(lines) and not lines[end].startswith("## "):
        end += 1
    body = [l for l in lines[start + 1:end] if not l.rstrip().endswith(MARK)]
    timed = [l for l in body if _TIMED.match(l)]
    others = [l for l in body if l.strip() and not _TIMED.match(l)]
    timed += [f"- {e.start}〜{e.end} {e.title} {MARK}" for e in events]

    def key(l: str) -> int:
        m = _TIMED.match(l)
        return int(m.group(1)) * 60 + int(m.group(2))

    timed.sort(key=key)  # 安定ソート：同じ時刻は手書きの行が先
    section = [PLAN_HEADING, ""] + others + ([""] if others and timed else []) + timed
    rest = lines[end:]
    if rest:
        section.append("")
    return "\n".join(lines[:start] + section + rest)


# --- 状態 ---

class Outlook:
    """トークンと最後に取れた予定をメモリに持つ。"""

    def __init__(self, fetch: Fetcher, on_events: Callable[[list[Event]], Awaitable[None]], notify: Callable[[dict], None]):
        self._fetch = fetch
        self._on_events = on_events
        self._notify = notify
        self._token: str | None = None
        self.events: list[Event] = []
        self.fetched_at: float | None = None
        self.expired = False
        self.error: str | None = None
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    @property
    def connected(self) -> bool:
        return self._token is not None and not self.expired

    def status(self) -> dict:
        return {
            "connected": self.connected,
            "expired": self.expired,
            "fetchedAt": self.fetched_at,
            "error": self.error,
            "events": [asdict(e) for e in self.events],
        }

    async def set_token(self, token: str) -> dict:
        self._token = token.strip().removeprefix("Bearer ").strip()
        self.expired = False
        await self.refresh()
        self._start_timer()
        return self.status()

    def clear(self) -> None:
        self._token = None
        self.expired = False
        self.error = None
        if self._task:
            self._task.cancel()
            self._task = None
        self._notify({"type": "outlook", **self.status()})

    async def refresh(self) -> dict:
        async with self._lock:
            if not self._token:
                return self.status()
            try:
                events = await self._fetch(self._token, dt.date.today())
            except Expired:
                self.expired = True  # 最後に取れた予定はそのまま表示に使う
                self.error = "トークンの期限が切れました。貼り直してください"
            except Exception as e:  # 通信の失敗など。トークンは捨てない
                log.warning("Outlook の予定を取れなかった: %s", type(e).__name__)
                self.error = "予定を取れませんでした。しばらくして試してください"
            else:
                self.events, self.fetched_at, self.error = events, time.time(), None
                await self._on_events(events)
            self._notify({"type": "outlook", **self.status()})
            return self.status()

    def _start_timer(self) -> None:
        if self._task and not self._task.done():
            return

        async def loop() -> None:
            while self.connected:
                await asyncio.sleep(REFRESH_SECONDS)
                await self.refresh()

        self._task = asyncio.create_task(loop())

    async def close(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
