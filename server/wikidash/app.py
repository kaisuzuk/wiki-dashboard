"""HTTP サーバー。API は /api/ 配下、それ以外は web/static の画面を配信する。"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import datetime as dt
import hashlib
import logging
import os
import shlex
import sys
import time
import types
import uuid
from pathlib import Path, PurePosixPath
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
from .indexes import regenerate as regenerate_indexes
from .review import Review, is_auto
from . import search as searching
from .ai_status import AiStatus
from . import worklog
from . import session_log
from . import sessions as outside
from . import tweets as tweeting
from . import lint as linting
from .wiki.git import GitError, WikiGit
from .term import TermManager
from .credits import Credits
from .outlook import Event, Outlook, demo_fetch, graph_fetch, merge_plan
from .wiki.mirror import Mirror
from .fileops import Exists, FileOps
from .wiki.store import Conflict, NotFound, PathError, WikiStore, nfc
from .wiki.watch import watch_wiki

log = logging.getLogger(__name__)

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; "
       "worker-src 'self' blob:; frame-src http://localhost:* http://127.0.0.1:* https://localhost:* https://127.0.0.1:*; "
       "frame-ancestors 'none'")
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


SAVE_MERGE = 300  # 画面からの保存（自動保存）は、同じファイルの続けての保存をこの秒数のあいだ1件にまとめる
APP_FILES = ("manifest.webmanifest", "icon-192.png", "icon-512.png")  # アプリとして入れるためのファイル（web/public）
SESSIONS_EVERY = 60  # 秒。Wiki の外の AI の作業記録を取り込みに見る間隔
LOG_SCAN = 2000  # 保存履歴・Claude の編集の記録を id で探す範囲


def default_message(files: list[str]) -> str:
    names = [Path(f).stem for f in files if not f.endswith("/_index.md")] or [Path(f).stem for f in files]
    head = "、".join(names[:3])
    return f"更新：{head}" + (f" ほか{len(names) - 3}件" if len(names) > 3 else "")


TEMPLATE = "_templates/daily.md"
DEFAULT_DAILY = "# {{date}}\n\n## 予定\n\n## 作業ログ\n\n## 下書き（M365 Copilot日報）\n"


def git_dir_for(config: Config, state_dir: Path) -> Path:
    """Wiki の Git 履歴の場所。設定 → Wiki の .git → 状態フォルダーの順に決める。"""
    if config.git_dir:
        return config.git_dir
    if (config.wiki_root / ".git").is_dir():
        return config.wiki_root / ".git"
    tag = hashlib.sha256(str(config.wiki_root).encode()).hexdigest()[:6]
    return state_dir / "git" / f"{config.wiki_root.name}-{tag}.git"


def trash_dir_for(config: Config, state_dir: Path) -> Path:
    """エクスプローラーで消したファイルの置き場所（Wiki の外）。"""
    tag = hashlib.sha256(str(config.wiki_root).encode()).hexdigest()[:6]
    return state_dir / "trash" / f"{config.wiki_root.name}-{tag}"


def claude_settings(state_dir: Path, port: int) -> Path:
    """Claude Code に渡す設定（応答の始まりと終わりをダッシュボードに知らせるフック）を書く。"""
    hook = Path(__file__).with_name("claude_hook.py")
    command = f"{shlex.quote(sys.executable)} {shlex.quote(str(hook))} {port}"
    entry = [{"hooks": [{"type": "command", "command": command, "timeout": 30}]}]
    quick = lambda matcher: [{"matcher": matcher, "hooks": [{"type": "command", "command": command, "timeout": 5}]}]  # noqa: E731
    path = state_dir / "claude-settings.json"
    state_dir.mkdir(parents=True, exist_ok=True)
    hooks = {"UserPromptSubmit": entry, "Stop": entry,
             # 作業状況（今していること・ToDo・許可待ち）
             "PreToolUse": quick("*"), "Notification": quick(""),
             # 作業状況（ToDo）と、Wiki のファイルを書いた直後の形式の検査（結果を Claude に返して直させる）
             "PostToolUse": quick("TodoWrite|TaskCreate|TaskUpdate")
             + [{"matcher": "Write|Edit|MultiEdit", "hooks": [{"type": "command", "command": f"{command} lint", "timeout": 10}]}]}
    path.write_bytes(orjson.dumps({"hooks": hooks}, option=orjson.OPT_INDENT_2))
    return path


AI_CLI = Path(__file__).with_name("ai_cli.py")
INTERRUPT_KEYS = ("\x03", "\x1b")  # ターミナルでの Ctrl+C と Esc（Claude Code の応答の中断）


def parent_prompt(port: int) -> str:
    """親（Wiki）の Claude Code に足すシステムプロンプト：作業の記録の始め方と、Wiki の外の作業の記録。"""
    cli = f"{shlex.quote(sys.executable)} {shlex.quote(str(AI_CLI))} {port}"
    return (
        "あなたは Wiki ダッシュボードの親セッションで、作業フォルダーは Wiki。"
        "リポジトリでの作業はダッシュボードの外（VSCode の Claude や Copilot など）で行う。"
        f"作業を始めると言われたら `{cli} start --title <作業名> [--related <Wiki のタスクのパス>]` で今日の Daily に記録を始める。"
        "Wiki の外の AI の作業は、ダッシュボードが作業ログに `### HH:MM〜HH:MM リポジトリ名：作業名` で取り込む。進捗やタスクの更新を頼まれたときは、その記録を材料にする。"
    )


REQUEST_MAX = 4_000  # 右サイドバーの「AI に頼む」の上限（文字）


def prompt_args(command: tuple[str, ...], prompt: str) -> tuple[str, ...]:
    """最初の指示を渡す引数（Claude Code は位置引数、Copilot CLI は -i。コマンド名のすぐ後ろに置く）。ほかのコマンドには渡さない。"""
    name = Path(command[0]).name.lower()
    return (prompt,) if name.startswith("claude") else ("-i", prompt) if name.startswith("copilot") else ()


def copilot_hooks(port: int) -> Path | None:
    """Copilot CLI のユーザー設定に、応答の始まりと終わりをダッシュボードに知らせるフックを置く。

    Claude Code と同じ形（UserPromptSubmit・Stop、snake_case の JSON）で受け取る。
    ダッシュボードが止まっていれば何もしない。Wiki の外で動く Copilot の応答は、サーバーが無視する。
    """
    home = Path(os.environ.get("COPILOT_HOME", "~/.copilot")).expanduser()
    hook = Path(__file__).with_name("claude_hook.py")
    command = f"{shlex.quote(sys.executable)} {shlex.quote(str(hook))} {port} copilot"
    entry = [{"type": "command", "bash": command, "timeoutSec": 30}]
    path = home / "hooks" / "wikidash.json"
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = orjson.dumps({"version": 1, "hooks": {"UserPromptSubmit": entry, "Stop": entry}}, option=orjson.OPT_INDENT_2)
        if not path.is_file() or path.read_bytes() != data:
            path.write_bytes(data)
        return path
    except OSError as e:
        log.warning("Copilot CLI のフックを置けない: %s", e)
        return None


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

    def change_today(change) -> bool:
        """今日の Daily に変更をかけて書く（なければテンプレートから作る）。ほかで変わっていたら読み直してかけ直す。"""
        return change_day(dt.date.today(), change)

    def change_day(day: dt.date, change) -> bool:
        """その日の Daily に変更をかけて書く（なければテンプレートから作る）。ほかで変わっていたら読み直してかけ直す。"""
        rel = daily_path(day)
        for _ in range(3):
            try:
                cur = store.read(rel)
                text, base = cur.text, cur.hash
            except NotFound:
                try:
                    tpl = store.read(TEMPLATE).text
                except (NotFound, PathError):
                    tpl = DEFAULT_DAILY
                text, base = tpl.replace("{{date}}", day.isoformat()), None
            new = change(text)
            if new == text and base is not None:
                return True
            try:
                store.write(rel, new, base)
                return True
            except Conflict:
                continue
        return False

    def record_start(work) -> bool:
        """作業記録を始める（記録中の作業は同じ時刻で終える）。work は title と related（Wiki のパス）を持つもの"""
        now = dt.datetime.now().strftime("%H:%M")
        rel = daily_path(dt.date.today())
        link = worklog.related_link(rel, work.related) if work.related else None
        if not change_today(lambda t: worklog.start_entry(t, now, work.title, link)):
            log.warning("作業記録を始められない: %s", work.title)
            return False
        return True

    async def on_outlook_events(events: list[Event]) -> None:
        await asyncio.to_thread(write_today_plan, events)

    git = WikiGit(config.wiki_root, git_dir_for(config, state_dir), config.excludes, store.is_visible)
    if git.exists:
        git.init()  # 除外の設定をそろえる
    claude_turns: dict[str, dict] = {}  # 応答中の Claude Code（session_id → 始まりの tree）
    ai = AiStatus()  # AI の作業状況（ターミナルごと）
    parent_prompted = asyncio.Event()  # 親（Wiki）の AI が指示を受け取ったとき



    review = Review(git, config.auto_files)
    files_ops = FileOps(store, trash_dir_for(config, state_dir))
    try:
        files_ops.prune()
    except OSError as e:
        log.warning("ゴミ箱を整理できない: %s", e)
    auto = lambda path: is_auto(path, config.auto_files)  # noqa: E731

    profiles = config.term_profiles()
    if config.claude_hooks:
        settings = claude_settings(state_dir, config.port)
        profiles = tuple(
            dataclasses.replace(p, command=(p.command[0], "--settings", str(settings), *p.command[1:]))
            if Path(p.command[0]).name == "claude" else p
            for p in profiles
        )
    # 親（Wiki）の Claude Code：作業の記録の始め方と、外の作業の報告の受け方を教える
    parent_guide = parent_prompt(config.port)
    profiles = tuple(
        dataclasses.replace(p, command=(*p.command, "--append-system-prompt", parent_guide)) if Path(p.command[0]).name == "claude" else p
        for p in profiles
    )
    terms = TermManager(profiles)
    if config.copilot_hooks:
        copilot_hooks(config.port)




    def in_wiki(cwd: str | None) -> bool:
        if not cwd:
            return True
        try:
            Path(cwd).resolve().relative_to(config.wiki_root)
            return True
        except (ValueError, OSError):
            return False

    # --- Wiki の外の AI の作業記録（session_log.py）を Daily に取り込む ---
    def import_sessions() -> int:
        at = dt.datetime.now().replace(second=0, microsecond=0)
        dirs = config.sessions_dirs if config.sessions_dirs is not None else outside.default_dirs()
        items = [x for d in dirs for x in outside.pending(d, at)]
        if not items:
            return 0
        readmes = {}
        try:
            entries = store.list_dir("2_projects")
        except (NotFound, PathError):
            entries = []
        for e in entries:
            if e.kind == "dir":
                try:
                    readmes[f"{e.path}/README.md"] = store.read(f"{e.path}/README.md").text
                except (NotFound, PathError):
                    pass
        projects = outside.repo_projects(readmes)
        done = 0
        for path, s in items:
            f = s["fields"]
            if f.get("場所") and in_wiki(f["場所"]):
                outside.mark(path, s, "なし（Wiki の中の作業）")
                continue
            start = session_log.parse_time(f.get("開始"))
            day = start.date()
            rel = daily_path(day)
            related = f.get("関連") if f.get("関連") and store.is_visible(f["関連"]) else projects.get(f.get("リポジトリ", ""))
            hm, lines = outside.block(s, rel, related)
            if change_day(day, lambda t: outside.insert_block(t, hm, lines)):
                outside.mark(path, s, rel)
                done += 1
        return done

    async def sessions_loop() -> None:
        while True:
            try:
                n = await asyncio.to_thread(import_sessions)
                if n:
                    log.info("Wiki の外の作業記録を %d 件取り込んだ", n)
            except Exception as e:  # noqa: BLE001
                log.warning("Wiki の外の作業記録を取り込めない: %s", e)
            await asyncio.sleep(SESSIONS_EVERY)

    outlook = Outlook(outlook_fetch or (demo_fetch if config.outlook_demo else graph_fetch), on_outlook_events, broker.publish)

    credits = Credits(config.credits, broker.publish)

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
        def write():
            target = store.resolve(rel)
            before = target.read_bytes() if target.is_file() else None
            return before, store.write(rel, text, base)

        try:
            before, f = await asyncio.to_thread(write)
        except PathError:
            return err(400, "bad_path")
        except Conflict as c:
            return err(409, "conflict", currentHash=c.current_hash)
        recent_writes[rel] = f.hash
        if git.exists:  # 保存履歴
            try:
                await asyncio.to_thread(git.record_save, rel, before, text.encode("utf-8"), SAVE_MERGE)
                broker.publish({"type": "git", "what": "save"})
            except GitError as e:
                log.warning("保存履歴を残せない: %s", e)
        return JSON({"path": f.path, "hash": f.hash, "mtime": f.mtime})

    async def file_op(request: Request) -> Response:
        """エクスプローラーの操作：create（{path, kind}）・rename（{from, to}）・delete（{path}）・restore（{id}）。"""
        op = request.path_params["op"]
        try:
            body = orjson.loads(await request.body())
        except ValueError:
            return err(400, "bad_body")
        if not isinstance(body, dict):
            return err(400, "bad_body")

        def run():
            if op == "create":
                kind = body.get("kind", "file")
                text = ""
                name = PurePosixPath(str(body.get("path", ""))).stem
                if kind == "file" and str(body.get("path", "")).lower().endswith(".md"):
                    text = f"# {name}\n"
                return {"path": files_ops.create(str(body.get("path", "")), kind, text)}
            if op == "rename":
                path, edits = files_ops.rename(str(body.get("from", "")), str(body.get("to", "")))
                for e in edits:
                    if git.exists:
                        try:
                            git.record_save(e.path, e.before, e.after)
                        except GitError as x:
                            log.warning("保存履歴を残せない: %s", x)
                return {"path": path, "links": [{"path": e.path, "count": e.count} for e in edits]}
            if op == "delete":
                return files_ops.delete(str(body.get("path", "")))
            if op == "restore":
                return {"path": files_ops.restore(str(body.get("id", "")))}
            raise KeyError(op)

        try:
            res = await asyncio.to_thread(run)
        except KeyError:
            return err(404, "not_found")
        except PathError:
            return err(400, "bad_path")
        except NotFound:
            return err(404, "not_found")
        except Exists:
            return err(409, "exists")
        except OSError as e:
            log.warning("ファイルを操作できない: %s", e)
            return err(500, "os_error")
        if op == "rename" and res["links"]:
            broker.publish({"type": "git", "what": "save"})
        return JSON(res)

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

    async def tweets_list(_: Request) -> Response:
        """直近のつぶやき（Daily の「## つぶやき」）。"""
        return JSON({"items": await asyncio.to_thread(tweeting.collect, store, dt.date.today())})

    async def tweets_sort(request: Request) -> Response:
        """つぶやきを、親の Claude と対話で整理する。keys（`path:line`）で選んだもの、なければ未整理のすべて。画面は親のターミナルを開く。"""
        try:
            body = orjson.loads(await request.body() or b"{}")
        except orjson.JSONDecodeError:
            return err(400, "bad_json")
        keys = body.get("keys") if isinstance(body, dict) else None
        items = await asyncio.to_thread(tweeting.collect, store, dt.date.today())
        if isinstance(keys, list):
            want = {str(k) for k in keys}
            items = [i for i in items if f"{i['path']}:{i['line']}" in want]
        else:
            items = [i for i in items if i["to"] is None]
        if not items:
            return err(400, "empty")
        return JSON({"delivered": await to_parent(tweeting.sort_message(items)), "count": len(items)})

    async def ai_request(request: Request) -> Response:
        """右サイドバーの「AI に頼む」：親（Wiki）の AI に依頼を渡す。動いていなければ、それを最初の指示にして起動する。"""
        try:
            body = orjson.loads(await request.body() or b"{}")
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        text = str(body.get("text") or "").strip()[:REQUEST_MAX]
        if not text:
            return err(400, "empty")
        return JSON({"delivered": await to_parent(text)})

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

    async def credits_status(_: Request) -> Response:
        return JSON(credits.status())

    async def credits_refresh(_: Request) -> Response:
        return JSON(await credits.refresh())

    async def term_list(_: Request) -> Response:
        return JSON({"terminals": terms.list(), "wiki": str(config.wiki_root)})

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
                    await s.send(msg["d"])  # 大きな貼り付けも最後まで送る
                    if msg["d"] in INTERRUPT_KEYS and (it := ai.interrupted(s.profile.id)) is not None:
                        # 中断の知らせ（応答の終わりとしては知らせない）
                        broker.publish({"type": "ai", "term": s.profile.id, "state": it["state"], "prev": None, "notice": ""})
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

    # --- Git と比較 ---
    async def git_status(_: Request) -> Response:
        info = {"enabled": git.exists, "dir": str(git.git_dir), "hooks": config.claude_hooks}
        if not git.exists:
            return JSON({**info, "changes": [], "last": None})
        changes = [c for c in await asyncio.to_thread(git.status) if not auto(c.path)]
        last = await asyncio.to_thread(git.log, None, 1)
        pending = await asyncio.to_thread(review.items)
        lint = {}
        for c in changes:
            if c.kind != "deleted" and (found := await asyncio.to_thread(linting.check_file, store, c.path)):
                lint[c.path] = [i.as_dict() for i in found]
        return JSON({**info, "changes": [c.as_dict() for c in changes], "last": last[0] if last else None, "review": pending, "lint": lint})

    async def git_init(_: Request) -> Response:
        await asyncio.to_thread(git.init)
        broker.publish({"type": "git", "what": "init"})
        return await git_status(_)

    async def git_commit(request: Request) -> Response:
        if not git.exists:
            return err(400, "no_repo")
        try:
            body = orjson.loads(await request.body())
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        paths, message = body.get("paths"), str(body.get("message") or "").strip()
        if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths) or not paths:
            return err(400, "bad_body")
        if any(not store.is_visible(p) or p.startswith("/") or ".." in p.split("/") for p in paths):
            return err(400, "bad_path")

        def run():
            indexes = regenerate_indexes(store)  # 索引と一覧を作り直してから入れる
            others = [c.path for c in git.status() if auto(c.path)]  # 自動で作り直すファイルも一緒に入れる
            files = sorted(set(paths) | set(indexes) | set(others))
            msg = message or default_message(files)
            return git.commit(files, msg), indexes, files

        try:
            sha, indexes, files = await asyncio.to_thread(run)
        except GitError as e:
            return err(409 if str(e) == "nothing_to_commit" else 500, "git", message=str(e))
        broker.publish({"type": "git", "what": "commit"})
        return JSON({"sha": sha, "indexes": indexes, "files": files})

    async def git_log(request: Request) -> Response:
        path = request.query_params.get("path") or None
        commits = await asyncio.to_thread(git.log, path, 50) if git.exists else []
        return JSON({"commits": commits})

    async def git_file(request: Request) -> Response:
        path = request.query_params.get("path", "")
        if not git.exists or not path or not store.is_visible(path):
            return JSON({"head": None, "entries": []})
        return JSON(await asyncio.to_thread(git.file_history, path))

    async def git_saves(request: Request) -> Response:
        path = request.query_params.get("path") or None
        recs = await asyncio.to_thread(git.records, "saves.jsonl", 300) if git.exists else []
        if path:
            recs = [r for r in recs if r.get("path") == path]
        return JSON({"saves": recs[:200]})

    async def git_claude(_: Request) -> Response:
        recs = await asyncio.to_thread(git.records, "claude.jsonl", 100) if git.exists else []
        return JSON({"turns": recs, "active": len(claude_turns)})

    async def git_source(request: Request) -> Response:
        """比較の前後の本文。kind = head（コミット済み↔今）/ commit / save / claude。"""
        q = request.query_params
        kind, path = q.get("kind", ""), q.get("path", "")
        if not git.exists:
            return err(400, "no_repo")

        def current() -> str | None:
            try:
                return store.read(path).text
            except (NotFound, PathError):
                return None

        def run() -> dict | None:
            if kind == "head":
                return {"before": git.show("HEAD", path), "after": current()}
            if kind == "commit":
                sha = q.get("sha", "")
                if not sha.isalnum():
                    return None
                parent = git.parent_of(sha)
                return {"before": git.show(parent, path) if parent else None, "after": git.show(sha, path)}
            if kind == "save":
                rec = next((r for r in git.records("saves.jsonl", LOG_SCAN) if r.get("id") == q.get("id")), None)
                if rec is None:
                    return None
                return {"before": git.blob(rec.get("before")), "after": git.blob(rec.get("after")), "path": rec["path"], "at": rec["at"]}
            if kind == "review":
                listed, before = review.base_text(path)
                return {"before": before, "after": current()} if listed else None
            if kind == "claude":
                rec = next((r for r in git.records("claude.jsonl", LOG_SCAN) if r.get("id") == q.get("id")), None)
                if rec is None:
                    return None
                return {"before": git.show(rec["before"], path), "after": git.show(rec["after"], path), "at": rec["at"],
                        "prompt": rec.get("prompt", "")}
            return None

        try:
            res = await asyncio.to_thread(run)
        except GitError as e:
            return err(500, "git", message=str(e))
        if res is None:
            return err(404, "not_found")
        return JSON({"path": path, **res})

    # --- 親（Wiki）の AI への連絡と、ダッシュボードの外の作業 ---


    async def to_parent(text: str) -> bool:
        """親（Wiki）の AI に伝える。動いていなければ、それを最初の指示にして起動する。"""
        parent = terms.get("claude") or next(iter(terms.sessions.values()), None)
        if parent is None or not parent.available():
            return False
        if parent.running:
            if not await parent.send("\x1b[200~" + text + "\x1b[201~"):  # 改行を含むので貼り付けとして、最後まで送る
                return False
            # 貼り付けが取り込まれたあとで Enter を送る。親の応答が始まった（UserPromptSubmit のフックが来た）と分かるまで、
            # 間をあけて押し直す（大きな貼り付けは取り込みに時間がかかり、早すぎる Enter は読み捨てられる）
            parent_prompted.clear()
            for wait in (1.0, 2.0, 3.0, 4.0):
                await asyncio.sleep(wait)
                parent.write("\r")
                try:
                    await asyncio.wait_for(parent_prompted.wait(), 2.0)
                    break
                except TimeoutError:
                    continue
        else:
            parent.once_args = prompt_args(parent.profile.command, text)
            parent.start()
        return True


    async def work_start(request: Request) -> Response:
        """ダッシュボードの外の作業の記録を始める（ai_cli.py start）。{title, related?}"""
        try:
            body = orjson.loads(await request.body() or b"{}")
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        title = " ".join(str(body.get("title") or "").split())
        if not title:
            return err(400, "empty_title")
        related = body.get("related")
        if related is not None and (not isinstance(related, str) or not store.is_visible(related)):
            return err(400, "bad_related")
        work = types.SimpleNamespace(title=title, related=related)
        if not await asyncio.to_thread(record_start, work):
            return err(409, "conflict")
        return JSON({"title": title, "daily": daily_path(dt.date.today())})






    # --- 検索（Wiki） ---
    wiki_files = searching.FileSet(config.wiki_root, tuple(config.excludes))

    def file_set(request: Request) -> searching.FileSet | None:
        sid = request.query_params.get("session", "")
        return wiki_files if not sid or sid == "wiki" else None

    async def list_files(request: Request) -> Response:
        """ファイル名で開く（Ctrl/⌘+P）ための一覧。"""
        fs = file_set(request)
        if fs is None:
            return err(404, "no_session")
        names = await asyncio.to_thread(fs.files)
        return JSON({"files": [nfc(n) for n in names]})

    async def search_text(request: Request) -> Response:
        """全文検索（Ctrl/⌘+Shift+F）。q・case・regex・dir（対象フォルダー）。"""
        fs = file_set(request)
        if fs is None:
            return err(404, "no_session")
        q = request.query_params
        try:
            result = await searching.search(fs, q.get("q", ""), case=q.get("case") == "1", regex=q.get("regex") == "1", scope=q.get("dir", ""))
        except searching.SearchError as e:
            return err(400, e.code)
        return JSON(result)







    # --- AI の変更の確認と切り戻し ---
    async def review_approve(request: Request) -> Response:
        body = orjson.loads(await request.body() or b"{}")
        paths = [p for p in body.get("paths", []) if isinstance(p, str)]
        done = await asyncio.to_thread(review.approve, paths)
        broker.publish({"type": "git", "what": "review"})
        return JSON({"approved": done})

    async def review_revert(request: Request) -> Response:
        """1つのファイルを、AI が書き換える前の内容に戻す。source = review（確認待ち）/ claude（その応答の前）。"""
        body = orjson.loads(await request.body() or b"{}")
        path, source = str(body.get("path") or ""), body.get("source", "review")
        if not git.exists or not store.is_visible(path):
            return err(404, "not_found")

        def run() -> dict | None:
            if source == "claude":
                rec = next((r for r in git.records("claude.jsonl", LOG_SCAN) if r.get("id") == body.get("id")), None)
                if rec is None or not any(f.get("path") == path for f in rec.get("files", [])):
                    return None
                target = review.claude_before(rec, path)
            else:
                target, listed = review.restore_to(path)
                if not listed:
                    return None
            file = store.resolve(path)
            before = file.read_bytes() if file.is_file() else None
            if target is None:
                file.unlink(missing_ok=True)
                h = None
            else:
                h = store.write(path, target.decode("utf-8"), store.current_hash(path)).hash
                git.record_save(path, before, target)
            if source == "review":
                review.forget(path)
            return {"path": path, "deleted": target is None, "hash": h}

        try:
            res = await asyncio.to_thread(run)
        except (PathError, Conflict):
            return err(409, "conflict")
        except GitError as e:
            return err(500, "git", message=str(e))
        if res is None:
            return err(404, "not_found")
        if res["hash"]:
            recent_writes[path] = res["hash"]
        broker.publish({"type": "git", "what": "review"})
        return JSON(res)

    def ai_term(body: dict) -> str | None:
        """フックを送ってきた AI のターミナル（Wiki の外で動く AI は扱わない）"""
        if not in_wiki(body.get("cwd")):
            return None
        agent = "copilot" if body.get("agent") == "copilot" else "claude"
        return agent if terms.get(agent) else next(iter(terms.sessions), None)

    def ai_update(body: dict) -> None:
        term = ai_term(body)
        if term is None:
            return
        prev = (ai.get(term) or {}).get("state")
        it = ai.update(term, body)
        if it is not None:
            broker.publish({"type": "ai", "term": term, "state": it["state"], "prev": prev, "notice": it["notice"]})

    def ai_list() -> list[dict]:
        out = []
        for tid, t in terms.sessions.items():
            st = ai.get(tid) or {}
            out.append({"term": tid, "session": "wiki", "title": "Wiki",
                        "agent": t.profile.name, "related": None, "running": t.running,
                        "state": st.get("state", "idle") if t.running else "stopped", "since": st.get("since"), "prompt": st.get("prompt", ""),
                        "tool": st.get("tool", ""), "notice": st.get("notice", ""), "todos": st.get("todos", []), "finished": st.get("finished")})
        return out

    async def ai_hook(request: Request) -> Response:
        """作業状況だけを受け取るフック（PreToolUse・PostToolUse・Notification）"""
        try:
            body = orjson.loads(await request.body())
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        ai_update(body)
        return JSON({"ok": True})

    async def lint_list(request: Request) -> Response:
        """Wiki の形式の検査（path があればそのファイル、なければタスク・案件・Incident・Notes と直近の Daily）"""
        rel = request.query_params.get("path")
        if rel:
            if not store.is_visible(rel):
                return err(400, "bad_path")
            found = await asyncio.to_thread(linting.check_file, store, rel)
        else:
            found = await asyncio.to_thread(linting.check_wiki, store)
        return JSON({"issues": [i.as_dict() for i in found]})

    async def lint_hook(request: Request) -> Response:
        """Claude が書いたファイルを検査する（PostToolUse のフック）。Wiki の外のファイルは見ない。"""
        try:
            body = orjson.loads(await request.body())
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        raw = str(body.get("file_path") or "")
        if not raw:
            return JSON({"issues": []})
        full = Path(raw) if os.path.isabs(raw) else Path(str(body.get("cwd") or config.wiki_root)) / raw
        try:
            rel = nfc(full.resolve().relative_to(config.wiki_root.resolve()).as_posix())
        except (ValueError, OSError):
            return JSON({"issues": []})
        if not store.is_visible(rel):
            return JSON({"issues": []})
        found = await asyncio.to_thread(linting.check_file, store, rel)
        return JSON({"issues": [i.as_dict() for i in found]})

    async def ai_status(_: Request) -> Response:
        return JSON({"items": ai_list()})

    async def ai_ask(request: Request) -> Response:
        """作業中の AI に話しかける（F-17）。応答中なら、AI はいまの作業のあとに読む。"""
        s = terms.get(request.path_params["term"])
        if s is None or not s.running:
            return err(404, "not_running")
        body = orjson.loads(await request.body() or b"{}")
        text = " ".join(str(body.get("text") or "").split())[:1000]
        if not text:
            return err(400, "empty")
        await s.send(text)
        await asyncio.sleep(0.3)
        s.write("\r")
        return JSON({"ok": True})

    async def claude_hook(request: Request) -> Response:
        """Claude Code の応答の始まり（UserPromptSubmit）と終わり（Stop）。間に変わったファイルを1件の記録にする。"""
        try:
            body = orjson.loads(await request.body())
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        event, sid = body.get("hook_event_name"), str(body.get("session_id") or "")
        ai_update(body)
        if event == "UserPromptSubmit" and in_wiki(body.get("cwd")):
            parent_prompted.set()  # 親の AI が指示を受け取った（報告の Enter が届いた）
        if not git.exists:
            return JSON({"ok": False})
        if not in_wiki(body.get("cwd")):  # Wiki の外で動く AI は Wiki を書かないので、記録しない
            return JSON({"ok": True, "skipped": "outside_wiki"})

        def finish(turn: dict) -> str:
            """応答の終わり。始まりから変わったファイルがあれば記録する。終わりの tree を返す。"""
            after = git.snapshot()
            changes = git.tree_changes(turn["before"], after)
            if changes:
                rec = {
                    "id": uuid.uuid4().hex[:12], "at": turn["at"], "end": time.time(), "session": sid[:8], "agent": turn.get("agent", "claude"),
                    "prompt": turn["prompt"], "before": turn["before"], "after": after,
                    "files": [c.as_dict() for c in changes]}
                git.append("claude.jsonl", rec)
                review.add_turn(rec)
            return after

        try:
            if event == "UserPromptSubmit":
                prev = claude_turns.pop(sid, None)  # 中断して Stop が来なかった応答は、ここで閉じる
                tree = await asyncio.to_thread(finish, prev) if prev else await asyncio.to_thread(git.snapshot)
                claude_turns[sid] = {"at": time.time(), "before": tree, "prompt": str(body.get("prompt") or "")[:300],
                                     "agent": "copilot" if body.get("agent") == "copilot" else "claude"}
                broker.publish({"type": "git", "what": "claude-start"})
            elif event == "Stop":
                turn = claude_turns.pop(sid, None)
                if turn:
                    await asyncio.to_thread(finish, turn)
                broker.publish({"type": "git", "what": "claude"})
        except GitError as e:
            log.warning("Claude の編集を記録できない: %s", e)
        return JSON({"ok": True})

    async def index(_: Request) -> Response:
        page = config.static_dir / "index.html"
        if not page.is_file():
            return Response("画面がビルドされていない（scripts/build-web.sh を実行する）", status_code=503,
                            media_type="text/plain; charset=utf-8")
        return FileResponse(page, headers={"cache-control": "no-cache"})

    async def app_file(request: Request) -> Response:
        """アプリとして入れるためのマニフェストとアイコン（web/public から web/static の直下に出る）。"""
        name = request.url.path.lstrip("/")
        page = config.static_dir / name
        if not page.is_file():
            return Response(status_code=404)
        media = "application/manifest+json" if name.endswith(".webmanifest") else "image/png"
        return FileResponse(page, media_type=media, headers={"cache-control": "no-cache"})

    @contextlib.asynccontextmanager
    async def lifespan(_app):
        stop = asyncio.Event()
        task = asyncio.create_task(watch_wiki(store, on_changes, stop, poll=config.poll))
        log.info("wiki: %s (poll=%s) mirror: %s", config.wiki_root, config.poll, config.mirror.target)
        credits.start()
        sessions_task = asyncio.create_task(sessions_loop()) if config.sessions_import else None
        try:
            yield
        finally:
            stop.set()
            task.cancel()
            if sessions_task:
                sessions_task.cancel()
            await outlook.close()
            await credits.close()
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
        Route("/api/files/{op}", file_op, methods=["POST"]),
        Route("/api/events", events),
        Route("/api/mirror", mirror_status, methods=["GET"]),
        Route("/api/mirror/run", mirror_run, methods=["POST"]),
        Route("/api/home", home, methods=["GET"]),
        Route("/api/tweets", tweets_list, methods=["GET"]),
        Route("/api/tweets/sort", tweets_sort, methods=["POST"]),
        Route("/api/ai/request", ai_request, methods=["POST"]),
        Route("/api/outlook", outlook_status, methods=["GET"]),
        Route("/api/outlook/token", outlook_token, methods=["PUT"]),
        Route("/api/outlook/token", outlook_clear, methods=["DELETE"]),
        Route("/api/outlook/refresh", outlook_refresh, methods=["POST"]),
        Route("/api/credits", credits_status, methods=["GET"]),
        Route("/api/credits/refresh", credits_refresh, methods=["POST"]),
        Route("/api/terminals", term_list, methods=["GET"]),
        Route("/api/git", git_status, methods=["GET"]),
        Route("/api/git/init", git_init, methods=["POST"]),
        Route("/api/git/commit", git_commit, methods=["POST"]),
        Route("/api/git/log", git_log, methods=["GET"]),
        Route("/api/git/saves", git_saves, methods=["GET"]),
        Route("/api/git/file", git_file, methods=["GET"]),
        Route("/api/git/claude", git_claude, methods=["GET"]),
        Route("/api/git/source", git_source, methods=["GET"]),
        Route("/api/claude/hook", claude_hook, methods=["POST"]),
        Route("/api/review/approve", review_approve, methods=["POST"]),
        Route("/api/work/start", work_start, methods=["POST"]),
        Route("/api/files", list_files, methods=["GET"]),
        Route("/api/search", search_text, methods=["GET"]),
        Route("/api/ai", ai_status, methods=["GET"]),
        Route("/api/ai/hook", ai_hook, methods=["POST"]),
        Route("/api/lint", lint_list, methods=["GET"]),
        Route("/api/lint/hook", lint_hook, methods=["POST"]),
        Route("/api/ai/{term}/ask", ai_ask, methods=["POST"]),
        Route("/api/review/revert", review_revert, methods=["POST"]),
        WebSocketRoute("/api/terminals/{id}", term_ws),
        Route("/", index),
        *(Route(f"/{name}", app_file) for name in APP_FILES),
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
    app.state.credits = credits
    app.state.terms = terms
    app.state.git = git
    return app
