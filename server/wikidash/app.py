"""HTTP サーバー。API は /api/ 配下、それ以外は web/static の画面を配信する。"""

from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import logging
from pathlib import Path
from typing import Any

import orjson
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, Response, StreamingResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send

from . import __version__
from .config import Config
from .events import Broker
from .home import collect as collect_home
from .term import TermManager
from .outlook import Event, Outlook, demo_fetch, graph_fetch, merge_plan
from .wiki.mirror import Mirror
from .wiki.store import Conflict, NotFound, PathError, WikiStore
from .wiki.watch import watch_wiki

log = logging.getLogger(__name__)

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; "
       "worker-src 'self' blob:")
WRITE_HEADER = "x-wikidash"  # 書き込みに必須。ほかのサイトからは付けられない


class JSON(Response):
    media_type = "application/json"

    def render(self, content: Any) -> bytes:
        return orjson.dumps(content)


def err(status: int, code: str, **extra) -> JSON:
    return JSON({"error": code, **extra}, status_code=status)


class GuardMiddleware:
    """書き込みと WebSocket は、自分の画面からの要求だけを受け付ける。"""

    def __init__(self, app: ASGIApp, port: int):
        self.app = app
        self.origins = {f"http://localhost:{port}", f"http://127.0.0.1:{port}"}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            headers = {k.decode().lower(): v.decode() for k, v in scope["headers"]}
            method = scope.get("method", "GET")
            unsafe = scope["type"] == "websocket" or method not in ("GET", "HEAD", "OPTIONS")
            origin = headers.get("origin")
            if scope["type"] == "websocket" and origin not in self.origins:
                await send({"type": "websocket.close", "code": 1008})
                return
            if unsafe and scope["type"] == "http":
                if (origin and origin not in self.origins) or headers.get(WRITE_HEADER) != "1":
                    await JSON({"error": "forbidden"}, status_code=403)(scope, receive, send)
                    return
        await self.app(scope, receive, send)


class SecurityHeaders:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def wrapped(message):
            if message["type"] == "http.response.start":
                headers = message.setdefault("headers", [])
                headers.append((b"content-security-policy", CSP.encode()))
                headers.append((b"x-content-type-options", b"nosniff"))
                headers.append((b"referrer-policy", b"no-referrer"))
            await send(message)

        await self.app(scope, receive, wrapped)


def daily_path(day: dt.date) -> str:
    year, week, _ = day.isocalendar()
    return f"1_daily/{year}-W{week:02d}/{day.isoformat()}.md"


TEMPLATE = "_templates/daily.md"
DEFAULT_DAILY = "# {{date}}\n\n## 予定\n\n## 作業ログ\n\n## 下書き（M365 Copilot日報）\n"


def create_app(config: Config, state_dir: Path | None = None, outlook_fetch=None) -> Starlette:
    store = WikiStore(config.wiki_root, config.excludes)
    broker = Broker()
    state_dir = state_dir or Path("~/.local/state/wikidash").expanduser()
    mirror = (
        Mirror(config.wiki_root, config.mirror.target, state_dir / "mirror.json",
               config.mirror.delay_seconds, broker.publish)
        if config.mirror.target else None
    )
    recent_writes: dict[str, str] = {}  # 自分で書いたファイルの hash（変更通知で区別する）

    def on_changes(items: list[dict]) -> None:
        for it in items:
            try:
                h = store.current_hash(it["path"]) if it["kind"] != "deleted" else None
            except (PathError, OSError):
                h = None
            it["hash"] = h
            it["self"] = h is not None and recent_writes.pop(it["path"], None) == h
        broker.publish({"type": "files", "changes": items})
        if mirror:
            mirror.schedule()

    def write_today_plan(events: list[Event]) -> None:
        """今日の Daily の「## 予定」に Outlook の予定を書き写す。ほかで変わっていたら読み直す。"""
        rel = daily_path(dt.date.today())
        for _ in range(3):
            try:
                cur = store.read(rel)
                text, base = cur.text, cur.hash
            except NotFound:
                try:
                    tpl = store.read(TEMPLATE).text
                except (NotFound, PathError):
                    tpl = DEFAULT_DAILY
                text, base = tpl.replace("{{date}}", dt.date.today().isoformat()), None
            merged = merge_plan(text, events)
            if merged == text and base is not None:
                return
            try:
                store.write(rel, merged, base)
                return
            except Conflict:
                continue

    async def on_outlook_events(events: list[Event]) -> None:
        await asyncio.to_thread(write_today_plan, events)

    terms = TermManager(config.term_profiles())

    outlook = Outlook(outlook_fetch or (demo_fetch if config.outlook_demo else graph_fetch), on_outlook_events, broker.publish)

    # --- API ---
    async def health(_: Request) -> Response:
        return JSON({"status": "ok", "version": __version__, "wiki": config.wiki_root.name,
                     "mirror": mirror is not None})

    async def tree(request: Request) -> Response:
        rel = request.query_params.get("dir", "")
        try:
            entries = await asyncio.to_thread(store.list_dir, rel)
        except PathError:
            return err(400, "bad_path")
        except NotFound:
            return err(404, "not_found")
        return JSON({"dir": rel, "entries": [e.__dict__ for e in entries]})

    async def read_file(request: Request) -> Response:
        rel = request.query_params.get("path", "")
        try:
            f = await asyncio.to_thread(store.read, rel)
        except PathError:
            return err(400, "bad_path")
        except NotFound:
            return err(404, "not_found")
        return JSON({"path": f.path, "text": f.text, "hash": f.hash, "mtime": f.mtime})

    async def write_file(request: Request) -> Response:
        body = orjson.loads(await request.body())
        rel, text, base = body.get("path", ""), body.get("text"), body.get("baseHash")
        if not isinstance(text, str):
            return err(400, "bad_body")
        try:
            f = await asyncio.to_thread(store.write, rel, text, base)
        except PathError:
            return err(400, "bad_path")
        except Conflict as c:
            return err(409, "conflict", currentHash=c.current_hash)
        recent_writes[rel] = f.hash
        return JSON({"path": f.path, "hash": f.hash, "mtime": f.mtime})

    async def raw(request: Request) -> Response:
        rel = request.query_params.get("path", "")
        try:
            target, media = await asyncio.to_thread(store.image, rel)
        except PathError:
            return err(400, "bad_path")
        except NotFound:
            return err(404, "not_found")
        headers = {"cache-control": "no-cache"}
        if media == "image/svg+xml":  # 直接開かれても中のスクリプトは動かさない
            headers["content-security-policy"] = "sandbox"
        return FileResponse(target, media_type=media, headers=headers)

    async def events(_: Request) -> Response:
        return StreamingResponse(broker.stream(), media_type="text/event-stream",
                                 headers={"cache-control": "no-store", "x-accel-buffering": "no"})

    async def mirror_status(_: Request) -> Response:
        return JSON(mirror.status() if mirror else {"target": None})

    async def mirror_run(_: Request) -> Response:
        if not mirror:
            return err(400, "mirror_disabled")
        result = await mirror.run()
        return JSON(result.as_dict(), status_code=200 if result.ok else 409)

    async def home(request: Request) -> Response:
        try:
            since = dt.date.fromisoformat(request.query_params.get("since", ""))
        except ValueError:
            since = dt.date.today() - dt.timedelta(days=60)
        return JSON({"files": await asyncio.to_thread(collect_home, store, since)})

    async def outlook_status(_: Request) -> Response:
        return JSON({**outlook.status(), "demo": config.outlook_demo})

    async def outlook_token(request: Request) -> Response:
        try:
            token = orjson.loads(await request.body()).get("token")
        except (orjson.JSONDecodeError, AttributeError):
            return err(400, "bad_body")
        if not isinstance(token, str) or not (token.strip() or config.outlook_demo):
            return err(400, "bad_body")
        return JSON({**await outlook.set_token(token or "demo"), "demo": config.outlook_demo})

    async def outlook_clear(_: Request) -> Response:
        outlook.clear()
        return JSON({**outlook.status(), "demo": config.outlook_demo})

    async def outlook_refresh(_: Request) -> Response:
        return JSON({**await outlook.refresh(), "demo": config.outlook_demo})

    async def term_list(_: Request) -> Response:
        return JSON({"terminals": terms.list()})

    async def term_ws(ws: WebSocket) -> None:
        """出力はバイナリで送り、状態は JSON で送る。画面からは入力・大きさ・起動だけを受け取る。"""
        s = terms.get(ws.path_params["id"])
        if s is None:
            await ws.close(code=4404)
            return
        await ws.accept()

        def size(q) -> tuple[int | None, int | None]:
            try:
                return int(q.get("cols")), int(q.get("rows"))
            except (TypeError, ValueError):
                return None, None

        cols, rows = size(ws.query_params)
        queue: asyncio.Queue = asyncio.Queue()
        queue.put_nowait(("state", s.state()))
        if s.buffer:
            queue.put_nowait(("out", bytes(s.buffer)))  # これまでの出力で画面を復元する

        def listener(kind: str, data) -> None:
            queue.put_nowait((kind, data))

        s.listeners.add(listener)

        async def pump() -> None:
            while True:
                kind, data = await queue.get()
                if kind == "out":
                    chunks = [data]
                    while not queue.empty() and queue._queue[0][0] == "out":  # まとめて送る
                        chunks.append(queue.get_nowait()[1])
                    await ws.send_bytes(b"".join(chunks))
                else:
                    await ws.send_text(orjson.dumps({"t": "state", **data}).decode())

        sender = asyncio.create_task(pump())
        if not s.started and s.available():
            s.start(cols, rows)
        elif s.running and cols and rows:
            s.resize(max(2, cols - 1), rows)  # 大きさを変えて描き直させる
            await asyncio.sleep(0.05)
            s.resize(cols, rows)
        try:
            while True:
                try:
                    msg = orjson.loads(await ws.receive_text())
                except orjson.JSONDecodeError:
                    continue
                t = msg.get("t") if isinstance(msg, dict) else None
                if t == "in" and isinstance(msg.get("d"), str):
                    s.write(msg["d"])
                elif t == "resize":
                    c, r = size(msg)
                    if c and r:
                        s.resize(c, r)
                elif t == "start":
                    c, r = size(msg)
                    if not s.running:
                        s.start(c, r)
                elif t == "restart":
                    c, r = size(msg)
                    await s.restart(c, r)
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            sender.cancel()
            s.listeners.discard(listener)

    async def index(_: Request) -> Response:
        page = config.static_dir / "index.html"
        if not page.is_file():
            return Response("画面がビルドされていない（web で npm run build）", status_code=503,
                            media_type="text/plain; charset=utf-8")
        return FileResponse(page, headers={"cache-control": "no-cache"})

    @contextlib.asynccontextmanager
    async def lifespan(_app):
        stop = asyncio.Event()
        task = asyncio.create_task(watch_wiki(store, on_changes, stop, poll=config.poll))
        log.info("wiki: %s (poll=%s) mirror: %s", config.wiki_root, config.poll, config.mirror.target)
        try:
            yield
        finally:
            stop.set()
            task.cancel()
            await outlook.close()
            await terms.close()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
            if mirror and mirror._timer:  # 終了前に写しを済ませる
                mirror._timer.cancel()
                with contextlib.suppress(Exception):
                    await mirror.run()

    routes = [
        Route("/api/health", health),
        Route("/api/tree", tree),
        Route("/api/file", read_file, methods=["GET"]),
        Route("/api/file", write_file, methods=["PUT"]),
        Route("/api/raw", raw, methods=["GET"]),
        Route("/api/events", events),
        Route("/api/mirror", mirror_status, methods=["GET"]),
        Route("/api/mirror/run", mirror_run, methods=["POST"]),
        Route("/api/home", home, methods=["GET"]),
        Route("/api/outlook", outlook_status, methods=["GET"]),
        Route("/api/outlook/token", outlook_token, methods=["PUT"]),
        Route("/api/outlook/token", outlook_clear, methods=["DELETE"]),
        Route("/api/outlook/refresh", outlook_refresh, methods=["POST"]),
        Route("/api/terminals", term_list, methods=["GET"]),
        WebSocketRoute("/api/terminals/{id}", term_ws),
        Route("/", index),
    ]
    if (config.static_dir / "assets").is_dir():
        routes.append(Mount("/assets", StaticFiles(directory=config.static_dir / "assets")))

    app = Starlette(
        routes=routes,
        lifespan=lifespan,
        middleware=[
            Middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"]),
            Middleware(GuardMiddleware, port=config.port),
            Middleware(SecurityHeaders),
        ],
    )
    app.state.store = store
    app.state.broker = broker
    app.state.mirror = mirror
    app.state.outlook = outlook
    app.state.terms = terms
    return app
