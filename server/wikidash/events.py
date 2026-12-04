"""画面への通知（Server-Sent Events）の配信。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

import orjson


class Broker:
    def __init__(self, queue_size: int = 256):
        self._subscribers: set[asyncio.Queue[bytes]] = set()
        self._queue_size = queue_size

    @property
    def count(self) -> int:
        return len(self._subscribers)

    def publish(self, event: dict) -> None:
        line = b"data: " + orjson.dumps(event) + b"\n\n"
        for q in list(self._subscribers):
            if q.full():  # 読まれていない接続は古い通知を捨てる
                q.get_nowait()
            q.put_nowait(line)

    async def stream(self, keepalive: float = 15.0) -> AsyncIterator[bytes]:
        q: asyncio.Queue[bytes] = asyncio.Queue(self._queue_size)
        self._subscribers.add(q)
        try:
            yield b"retry: 2000\n\n"
            while True:
                try:
                    yield await asyncio.wait_for(q.get(), keepalive)
                except TimeoutError:
                    yield b": keepalive\n\n"
        finally:
            self._subscribers.discard(q)
