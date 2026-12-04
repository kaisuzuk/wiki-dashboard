"""Wiki の変更を監視し、画面と OneDrive への写しに知らせる。"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from pathlib import Path

from watchfiles import Change, awatch

from .store import WikiStore, nfc

log = logging.getLogger(__name__)

_KIND = {Change.added: "added", Change.modified: "modified", Change.deleted: "deleted"}


async def watch_wiki(
    store: WikiStore,
    on_changes: Callable[[list[dict]], None],
    stop: asyncio.Event,
    poll: bool = False,
) -> None:
    def relpath(path: str) -> str | None:
        try:
            rel = Path(path).resolve().relative_to(store.root).as_posix()
        except ValueError:
            return None
        # macOS は濁点などを分けた形（NFD）で返すことがあるので、NFC にそろえる
        return nfc(rel)

    def keep(_change: Change, path: str) -> bool:
        rel = relpath(path)
        # Wiki のフォルダー自体（"."）の通知は macOS の起動直後に届くことがあるので除く
        if rel is None or rel == ".":
            return False
        return store.is_visible(rel) and not Path(path).name.startswith(".wikidash-")

    async for changes in awatch(
        store.root,
        watch_filter=keep,
        stop_event=stop,
        force_polling=poll,
        poll_delay_ms=1000,
        debounce=200,
        step=50,
    ):
        items = []
        for change, path in changes:
            rel = relpath(path)
            if rel and rel != ".":
                items.append({"kind": _KIND.get(change, "modified"), "path": rel})
        if not items:
            continue
        items.sort(key=lambda x: x["path"])
        log.debug("changes: %s", items)
        on_changes(items)
