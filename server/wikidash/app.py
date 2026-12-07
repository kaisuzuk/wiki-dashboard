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
from .indexes import regenerate as regenerate_indexes
from .review import Review
from . import repo_git
from . import search as searching
from .ai_status import AiStatus
from .sessions import SessionStore, prompt_args, resume_args
from . import worklog
from .wiki.git import GitError, WikiGit
from .term import TermManager
from .credits import Credits
from .outlook import Event, Outlook, demo_fetch, graph_fetch, merge_plan
from .wiki.mirror import Mirror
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
             "PreToolUse": quick("*"), "PostToolUse": quick("TodoWrite|TaskCreate|TaskUpdate"), "Notification": quick("")}
    path.write_bytes(orjson.dumps({"hooks": hooks}, option=orjson.OPT_INDENT_2))
    return path


REPORT_WAIT = 240  # 子セッションの報告を待つ秒数（過ぎたら報告なしで親に渡す）
AI_CLI = Path(__file__).with_name("ai_cli.py")


def parent_prompt(port: int, sessions) -> str:
    """親（Wiki）の Claude Code に足すシステムプロンプト：作業の記録の始め方と報告の受け方。"""
    cli = f"{shlex.quote(sys.executable)} {shlex.quote(str(AI_CLI))} {port}"
    return (
        "あなたは Wiki ダッシュボードの親セッションで、作業フォルダーは Wiki。"
        "リポジトリでの作業はダッシュボードの外（VSCode の Claude や Copilot など）で行う。"
        f"作業を始めると言われたら `{cli} start --title <作業名> [--related <Wiki のタスクのパス>]` で今日の Daily に記録を始める。"
        "外の作業が終わると報告が届くので、その内容を Wiki（今日の Daily の作業ログと関連タスク）に反映する。"
    )


REPORT_MAX = 50_000  # ai_cli.py done で受け取る報告の上限（文字）


def report_message(what: str, title: str, done: bool, report: str | None, related: str | None) -> str:
    """作業の報告を親（Wiki）の Claude に渡すときの依頼文。Daily の書き方は Wiki の Skill「work-session」に任せる。"""
    block = title if done else f"{title}（中断）"
    return (f"{what}が{'完了' if done else '中断'}しました。"
            + (f"報告：\n\n{report.strip()}\n\nこの報告をもとに、" if report else "報告はありません。作業の内容が分かる範囲で、")
            + f"今日の Daily（{daily_path(dt.date.today())}）の作業ログの「{block}」の時間ブロックの「進捗」と「残課題」を、Wiki の Skill「work-session」の「終了」に従って書いてください。"
            + (f"関連するタスク {related} の{'状態を done にし、' if done else ''}メモに結果を1〜2行で足してください。" if related else "")
            + "書いたら、何をしたかを短く教えてください。")


REPO_EXCLUDES = (".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".cache")
REPO_FILE_MAX = 1_000_000  # リポジトリのファイルを画面に出す上限（バイト）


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
            new = change(text)
            if new == text and base is not None:
                return True
            try:
                store.write(rel, new, base)
                return True
            except Conflict:
                continue
        return False

    def record_start(child) -> bool:
        """作業記録を始める（記録中の作業は同じ時刻で終える）。child は title と related（Wiki のパス）を持つもの"""
        now = dt.datetime.now().strftime("%H:%M")
        rel = daily_path(dt.date.today())
        link = worklog.related_link(rel, child.related) if child.related else None
        if not change_today(lambda t: worklog.start_entry(t, now, child.title, link)):
            log.warning("作業記録を始められない: %s", child.title)
            return False
        return True

    def record_stop(child, pause: bool) -> bool:
        """その作業が記録中なら終える（中断なら作業名に「（中断）」）。記録中でなかったら False"""
        now = dt.datetime.now().strftime("%H:%M")
        stopped = False

        def change(t: str) -> str:
            nonlocal stopped
            new = worklog.stop_entry(t, now, pause, child.title)
            stopped = new != t
            return new

        if not change_today(change):
            log.warning("作業記録を終えられない: %s", child.title)
        return stopped

    async def on_outlook_events(events: list[Event]) -> None:
        await asyncio.to_thread(write_today_plan, events)

    git = WikiGit(config.wiki_root, git_dir_for(config, state_dir), config.excludes, store.is_visible)
    if git.exists:
        git.init()  # 除外の設定をそろえる
    claude_turns: dict[str, dict] = {}  # 応答中の Claude Code（session_id → 始まりの tree）
    ai = AiStatus()  # AI の作業状況（ターミナルごと）
    parent_prompted = asyncio.Event()  # 親（Wiki）の AI が指示を受け取ったとき
    child_turns: dict[str, dict] = {}  # 応答中の子セッションの AI（子の id → 始まりの tree）
    turns_dir = state_dir / "repo-turns"  # 子セッションの AI の応答ごとの変更（<子の id>.jsonl）

    def child_turn_records(cid: str) -> list[dict]:
        try:
            lines = (turns_dir / f"{cid}.jsonl").read_bytes().splitlines()
        except FileNotFoundError:
            return []
        out = []
        for line in reversed(lines[-300:]):
            try:
                out.append(orjson.loads(line))
            except orjson.JSONDecodeError:
                continue
        return out

    def child_turn(child, event: str, body: dict) -> None:
        """子の AI の応答の始まりと終わりにリポジトリを tree にし、変わったファイルを応答ごとに残す。"""
        repo = sessions.repos.get(child.repo)
        if repo is None or not repo_git.is_repo(repo.path):
            return
        if event == "UserPromptSubmit":
            prev = child_turns.pop(child.id, None)
            now = repo_git.snapshot(repo.path)
            if prev:
                close_turn(child, prev, now)
            child_turns[child.id] = {"at": time.time(), "before": now, "prompt": str(body.get("prompt") or "")[:300],
                                     "agent": "copilot" if body.get("agent") == "copilot" else "claude"}
        elif event == "Stop" and (turn := child_turns.pop(child.id, None)):
            close_turn(child, turn, repo_git.snapshot(repo.path))

    def close_turn(child, turn: dict, after: str) -> None:
        files = repo_git.diff_trees(sessions.repos[child.repo].path, turn["before"], after)
        if files:
            rec = {"id": uuid.uuid4().hex[:12], "at": turn["at"], "end": time.time(), "agent": turn["agent"],
                   "prompt": turn["prompt"], "before": turn["before"], "after": after, "files": files}
            turns_dir.mkdir(parents=True, exist_ok=True)
            with (turns_dir / f"{child.id}.jsonl").open("ab") as f:
                f.write(orjson.dumps(rec) + b"\n")
    review = Review(git)

    profiles = config.term_profiles()
    if config.claude_hooks:
        settings = claude_settings(state_dir, config.port)
        profiles = tuple(
            dataclasses.replace(p, command=(p.command[0], "--settings", str(settings), *p.command[1:]))
            if Path(p.command[0]).name == "claude" else p
            for p in profiles
        )
    # 子セッション：AI は Wiki のターミナルと同じ定義（フックつき）を、作業フォルダーをリポジトリにして使う
    sessions = SessionStore(state_dir / "sessions.json", config.repos, profiles)
    # 親（Wiki）の Claude Code：子セッションの作り方を教える
    parent_guide = parent_prompt(config.port, sessions)
    sessions.finish_command = f"{shlex.quote(sys.executable)} {shlex.quote(str(AI_CLI))} {config.port} finish --outcome done"
    profiles = tuple(
        dataclasses.replace(p, command=(*p.command, "--append-system-prompt", parent_guide)) if Path(p.command[0]).name == "claude" else p
        for p in profiles
    )
    terms = TermManager(profiles)
    if config.copilot_hooks:
        copilot_hooks(config.port)

    def child_env(child) -> dict[str, str]:
        return {**os.environ, "WIKIDASH_CHILD": child.id}

    for child in sessions.children:
        if child.state != "active":
            sessions.set_state(child, "active")
        if (p := sessions.profile(child)) is not None:
            terms.add(p, child_env(child), resume_args(p.command, child.ai_session))  # 前の会話から続ける
    finishing: dict[str, asyncio.Task] = {}  # 報告を待っている子セッション（id → 時間切れの見張り）
    repo_stores: dict[str, WikiStore] = {}

    def repo_store(rid: str) -> WikiStore | None:
        repo = sessions.repos.get(rid)
        if repo is None or not repo.path.is_dir():
            return None
        if rid not in repo_stores:
            repo_stores[rid] = WikiStore(repo.path, REPO_EXCLUDES)
        return repo_stores[rid]

    def in_wiki(cwd: str | None) -> bool:
        if not cwd:
            return True
        try:
            Path(cwd).resolve().relative_to(config.wiki_root)
            return True
        except (ValueError, OSError):
            return False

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

    async def credits_status(_: Request) -> Response:
        return JSON(credits.status())

    async def credits_refresh(_: Request) -> Response:
        return JSON(await credits.refresh())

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
                    await s.send(msg["d"])  # 大きな貼り付けも最後まで送る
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
        changes = await asyncio.to_thread(git.status)
        last = await asyncio.to_thread(git.log, None, 1)
        pending = await asyncio.to_thread(review.items)
        return JSON({**info, "changes": [c.as_dict() for c in changes], "last": last[0] if last else None, "review": pending})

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
            files = sorted(set(paths) | set(indexes))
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

    # --- 子セッション ---
    async def session_list(_: Request) -> Response:
        return JSON(sessions.describe())

    async def session_create(request: Request) -> Response:
        try:
            body = orjson.loads(await request.body() or b"{}")
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        related = body.get("related")
        if related is not None and (not isinstance(related, str) or not store.is_visible(related)):
            related = None
        try:
            child = sessions.create(str(body.get("repo") or ""), str(body.get("agent") or ""), str(body.get("title") or ""),
                                    related, str(body.get("prompt") or ""))
        except ValueError as e:
            return err(400, str(e))

        def handoff() -> str:
            text = None
            if child.related:
                try:
                    text = store.read(child.related).text
                except (NotFound, PathError):
                    pass
            return sessions.write_handoff(child, text)

        def base() -> None:
            """作業を始めたときのリポジトリの作業ツリーを覚える（この作業で変わったファイルを出すため）"""
            repo = sessions.repos[child.repo].path
            try:
                sessions.set_base(child, repo_git.snapshot(repo) if repo_git.is_repo(repo) else None)
            except repo_git.RepoGitError as e:
                log.warning("作業を始めたときのリポジトリを覚えられない: %s", e)

        first = await asyncio.to_thread(handoff)
        await asyncio.to_thread(base)
        await asyncio.to_thread(record_start, child)
        p = sessions.profile(child)
        if p is not None:
            terms.add(p, child_env(child), prompt_args(p.command, first))
        broker.publish({"type": "sessions", "created": child.id})
        return JSON(sessions.describe() | {"created": child.id})

    async def to_parent(text: str) -> bool:
        """親（Wiki）の AI に伝える。動いていなければ、それを最初の指示にして起動する。"""
        parent = terms.get("claude") or next((s for k, s in terms.sessions.items() if not k.startswith("s-")), None)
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

    async def complete_child(cid: str) -> None:
        """報告がそろった（か時間切れの）子セッションを閉じ、親に報告を渡す。"""
        task = finishing.pop(cid, None)
        if task and task is not asyncio.current_task():
            task.cancel()
        child = sessions.get(cid)
        if child is None:
            return
        report = sessions.report_path(child)
        has_report = report.is_file() and report.stat().st_size > 0
        await terms.remove(child.term_id)
        sessions.remove(cid)
        done = child.outcome == "done"
        repo = sessions.repos.get(child.repo)
        msg = report_message(f"子セッションの作業「{child.title}」（リポジトリ {repo.name if repo else child.repo}）", child.title, done,
                             report.read_text(encoding="utf-8", errors="replace") if has_report else None, child.related)
        delivered = await to_parent(msg)
        broker.publish({"type": "sessions"})
        broker.publish({"type": "child-done", "id": cid, "title": child.title, "outcome": child.outcome,
                        "report": has_report, "delivered": delivered})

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

    async def work_done(request: Request) -> Response:
        """ダッシュボードの外の作業を終え（ai_cli.py done）、報告を親の Claude に渡す。{title, report?, outcome, related?}"""
        try:
            body = orjson.loads(await request.body() or b"{}")
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        title = " ".join(str(body.get("title") or "").split())
        if not title:
            return err(400, "empty_title")
        report = body.get("report")
        if report is not None and (not isinstance(report, str) or len(report) > REPORT_MAX):
            return err(400, "bad_report")
        related = body.get("related")
        if related is not None and (not isinstance(related, str) or not store.is_visible(related)):
            related = None
        done = body.get("outcome") != "paused"
        work = types.SimpleNamespace(title=title, related=related)
        stopped = await asyncio.to_thread(record_stop, work, not done)
        msg = report_message(f"作業「{title}」", title, done, report if report and report.strip() else None, related)
        delivered = await to_parent(msg)
        # 画面は子セッションの完了と同じに扱う（Wiki に戻り、親のターミナルを開いて知らせる）
        broker.publish({"type": "child-done", "id": "", "title": title, "outcome": "done" if done else "paused",
                        "report": bool(report and report.strip()), "delivered": delivered})
        return JSON({"stopped": stopped, "delivered": delivered})

    async def session_finish(request: Request) -> Response:
        """この作業を閉じる：outcome = done（完了）/ paused（中断）。AI に報告を書かせ、書けたら親に渡す。"""
        child = sessions.get(request.path_params["id"])
        if child is None:
            return err(404, "not_found")
        body = orjson.loads(await request.body() or b"{}")
        outcome = "paused" if body.get("outcome") == "paused" else "done"
        by_ai = body.get("by") == "ai"  # 子の AI が自分で終えるとき（ai_cli.py finish）。報告はその応答の最後に書く
        if child.state == "reporting" and child.id in finishing:
            return JSON(sessions.describe())
        sessions.set_state(child, "reporting", outcome)
        await asyncio.to_thread(record_stop, child, outcome == "paused")
        broker.publish({"type": "child-finish", "id": child.id, "title": child.title, "outcome": outcome})
        s = terms.get(child.term_id)
        if s is None or not s.running:
            await complete_child(child.id)
            return JSON(sessions.describe())
        sessions.report_path(child).unlink(missing_ok=True)
        if not by_ai:
            await s.send(sessions.report_request(child))
            await asyncio.sleep(0.6)
            s.write("\r")

        async def timeout() -> None:
            await asyncio.sleep(REPORT_WAIT)
            await complete_child(child.id)

        finishing[child.id] = asyncio.create_task(timeout())
        broker.publish({"type": "sessions"})
        return JSON(sessions.describe())

    async def session_delete(request: Request) -> Response:
        child = sessions.remove(request.path_params["id"])
        if child is None:
            return err(404, "not_found")
        await terms.remove(child.term_id)
        broker.publish({"type": "sessions"})
        return JSON(sessions.describe())

    async def repo_tree(request: Request) -> Response:
        rs = repo_store(request.query_params.get("repo", ""))
        if rs is None:
            return err(404, "no_repo")
        try:
            entries = await asyncio.to_thread(rs.list_dir, request.query_params.get("dir", ""))
        except PathError:
            return err(400, "bad_path")
        except NotFound:
            return err(404, "not_found")
        return JSON({"entries": [e.__dict__ for e in entries]})

    async def repo_file(request: Request) -> Response:
        """リポジトリのファイルを読むだけ（書き換えは子セッションの AI か、ほかのエディターで行う）。"""
        rs = repo_store(request.query_params.get("repo", ""))
        if rs is None:
            return err(404, "no_repo")
        rel = request.query_params.get("path", "")

        def read() -> dict:
            target = rs.resolve(rel)
            if not target.is_file():
                raise NotFound(rel)
            size = target.stat().st_size
            data = target.read_bytes()[:REPO_FILE_MAX]
            binary = b"\0" in data[:8000]
            return {"path": rel, "text": "" if binary else data.decode("utf-8", "replace"), "binary": binary,
                    "size": size, "truncated": size > REPO_FILE_MAX}

        try:
            return JSON(await asyncio.to_thread(read))
        except PathError:
            return err(400, "bad_path")
        except NotFound:
            return err(404, "not_found")

    # --- 検索（Wiki と、子セッションのリポジトリ。session がなければ Wiki） ---
    wiki_files = searching.FileSet(config.wiki_root, tuple(config.excludes))
    repo_files: dict[str, searching.FileSet] = {}

    def file_set(request: Request) -> searching.FileSet | None:
        sid = request.query_params.get("session", "")
        if not sid or sid == "wiki":
            return wiki_files
        child, path = child_repo(request)
        if child is None:
            return None
        if child.repo not in repo_files:
            repo_files[child.repo] = searching.FileSet(path, REPO_EXCLUDES, use_git=repo_git.is_repo(path))
        return repo_files[child.repo]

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

    def child_repo(request: Request):
        child = sessions.get(request.query_params.get("session", ""))
        repo = sessions.repos.get(child.repo) if child else None
        return (child, repo.path) if repo and repo.path.is_dir() else (None, None)

    async def repo_changes(request: Request) -> Response:
        """子セッションの作業で変わったファイル（作業を始めたときから今まで）。"""
        child, path = child_repo(request)
        if child is None:
            return err(404, "not_found")

        def run() -> dict:
            if not repo_git.is_repo(path):
                return {"git": False, "since": None, "changes": []}
            return {"git": True, "since": "start" if child.base else "head",
                    "changes": repo_git.changes(path, repo_git.base_of(path, child.base))}

        try:
            return JSON(await asyncio.to_thread(run))
        except repo_git.RepoGitError as e:
            return err(500, "git_error", message=str(e)[:300])

    async def repo_diff(request: Request) -> Response:
        """子セッションの作業で変わったファイルの、始めたときと今の本文。"""
        child, path = child_repo(request)
        if child is None:
            return err(404, "not_found")
        rel = request.query_params.get("path", "")
        rs = repo_store(child.repo)

        q = request.query_params
        kind, rid = q.get("kind", "start"), q.get("id", "")

        def run() -> dict | None:
            target = rs.resolve(rel)  # リポジトリの外は読まない
            if kind == "turn":
                rec = next((r for r in child_turn_records(child.id) if r.get("id") == rid), None)
                return {"path": rel, "before": repo_git.show(path, rec["before"], rel), "after": repo_git.show(path, rec["after"], rel)} if rec else None
            if kind == "commit":
                if not rid.isalnum():
                    return None
                parent = repo_git.parent_of(path, rid)
                return {"path": rel, "before": repo_git.show(path, parent, rel) if parent else None, "after": repo_git.show(path, rid, rel)}
            after = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else None
            return {"path": rel, "before": repo_git.show(path, repo_git.base_of(path, child.base), rel), "after": after}

        try:
            res = await asyncio.to_thread(run)
        except PathError:
            return err(400, "bad_path")
        except repo_git.RepoGitError as e:
            return err(500, "git_error", message=str(e)[:300])
        return JSON(res) if res is not None else err(404, "not_found")

    async def repo_turns(request: Request) -> Response:
        """子セッションの AI の応答ごとの変更（新しい順）。"""
        child, _ = child_repo(request)
        if child is None:
            return err(404, "not_found")
        recs = await asyncio.to_thread(child_turn_records, child.id)
        return JSON({"turns": [{k: r[k] for k in ("id", "at", "end", "agent", "prompt", "files") if k in r} for r in recs],
                     "active": int(child.id in child_turns)})

    async def repo_log(request: Request) -> Response:
        child, path = child_repo(request)
        if child is None:
            return err(404, "not_found")
        try:
            return JSON({"commits": await asyncio.to_thread(repo_git.log, path, request.query_params.get("path") or None)})
        except repo_git.RepoGitError as e:
            return err(500, "git_error", message=str(e)[:300])

    async def repo_history(request: Request) -> Response:
        """開いているファイルの履歴：この作業の変更・AI の応答・コミット（新しい順）。"""
        child, path = child_repo(request)
        rel = request.query_params.get("path", "")
        if child is None or not rel:
            return err(404, "not_found")

        def run() -> dict:
            if not repo_git.is_repo(path):
                return {"start": None, "entries": []}
            start = next((c for c in repo_git.changes(path, repo_git.base_of(path, child.base)) if c["path"] == rel), None)
            entries = []
            for r in child_turn_records(child.id):
                f = next((f for f in r.get("files", []) if f.get("path") == rel), None)
                if f:
                    entries.append({"type": "turn", "id": r["id"], "at": r["at"], "end": r.get("end"), "prompt": r.get("prompt", ""),
                                    "agent": r.get("agent", "claude"), "added": f.get("added", 0), "removed": f.get("removed", 0)})
            for c in repo_git.log(path, rel, 30):
                f = next((f for f in c["files"] if f["path"] == rel), None)
                entries.append({"type": "commit", "sha": c["sha"], "at": c["at"], "message": c["message"],
                                "added": f["added"] if f else 0, "removed": f["removed"] if f else 0})
            entries.sort(key=lambda e: -(e.get("end") or e["at"]))
            return {"start": {"added": start["added"], "removed": start["removed"]} if start else None,
                    "since": "start" if child.base else "head", "entries": entries}

        try:
            return JSON(await asyncio.to_thread(run))
        except repo_git.RepoGitError as e:
            return err(500, "git_error", message=str(e)[:300])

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

    def ai_term(child, body: dict) -> str | None:
        """フックを送ってきた AI のターミナル"""
        if child is not None:
            return child.term_id
        if not in_wiki(body.get("cwd")):
            return None
        agent = "copilot" if body.get("agent") == "copilot" else "claude"
        return agent if terms.get(agent) else next((k for k in terms.sessions if not k.startswith("s-")), None)

    def ai_update(child, body: dict) -> None:
        term = ai_term(child, body)
        if term is None:
            return
        prev = (ai.get(term) or {}).get("state")
        it = ai.update(term, body)
        if it is not None:
            broker.publish({"type": "ai", "term": term, "state": it["state"], "prev": prev, "notice": it["notice"]})

    def ai_list() -> list[dict]:
        out = []
        for tid, t in terms.sessions.items():
            child = next((c for c in sessions.children if c.term_id == tid), None)
            if tid.startswith("s-") and child is None:
                continue
            st = ai.get(tid) or {}
            out.append({"term": tid, "session": child.id if child else "wiki", "title": child.title if child else "Wiki",
                        "agent": t.profile.name, "related": child.related if child else None, "running": t.running,
                        "state": st.get("state", "idle") if t.running else "stopped", "since": st.get("since"), "prompt": st.get("prompt", ""),
                        "tool": st.get("tool", ""), "notice": st.get("notice", ""), "todos": st.get("todos", []), "finished": st.get("finished")})
        return out

    async def ai_hook(request: Request) -> Response:
        """作業状況だけを受け取るフック（PreToolUse・PostToolUse・Notification）"""
        try:
            body = orjson.loads(await request.body())
        except orjson.JSONDecodeError:
            return err(400, "bad_body")
        ai_update(sessions.get(str(body.get("child") or "")), body)
        return JSON({"ok": True})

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
        child = sessions.get(str(body.get("child") or ""))
        ai_update(child, body)
        if child is None and event == "UserPromptSubmit" and in_wiki(body.get("cwd")):
            parent_prompted.set()  # 親の AI が指示を受け取った（報告の Enter が届いた）
        if child is not None:
            await asyncio.to_thread(sessions.set_ai_session, child, sid)
            try:
                await asyncio.to_thread(child_turn, child, event, body)
            except repo_git.RepoGitError as e:
                log.warning("子セッションの応答の変更を残せない: %s", e)
            broker.publish({"type": "repo", "session": child.id})  # 子のリポジトリの変更を読み直させる
            if child.state == "reporting" and event == "Stop":
                message = str(body.get("message") or "").strip()
                if message:  # Claude Code は報告を最後の応答として書く
                    await asyncio.to_thread(sessions.report_path(child).write_text, message + "\n", "utf-8")
                if sessions.report_path(child).is_file():
                    asyncio.create_task(complete_child(child.id))  # 報告がそろったので親に渡す
        if not git.exists:
            return JSON({"ok": False})
        if not in_wiki(body.get("cwd")):  # リポジトリで動く子セッションは Wiki を書かないので、記録しない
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
            return Response("画面がビルドされていない（web で npm run build）", status_code=503,
                            media_type="text/plain; charset=utf-8")
        return FileResponse(page, headers={"cache-control": "no-cache"})

    @contextlib.asynccontextmanager
    async def lifespan(_app):
        stop = asyncio.Event()
        task = asyncio.create_task(watch_wiki(store, on_changes, stop, poll=config.poll))
        log.info("wiki: %s (poll=%s) mirror: %s", config.wiki_root, config.poll, config.mirror.target)
        credits.start()
        try:
            yield
        finally:
            stop.set()
            task.cancel()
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
        Route("/api/events", events),
        Route("/api/mirror", mirror_status, methods=["GET"]),
        Route("/api/mirror/run", mirror_run, methods=["POST"]),
        Route("/api/home", home, methods=["GET"]),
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
        Route("/api/work/done", work_done, methods=["POST"]),
        Route("/api/sessions", session_list, methods=["GET"]),
        Route("/api/sessions", session_create, methods=["POST"]),
        Route("/api/sessions/{id}", session_delete, methods=["DELETE"]),
        Route("/api/sessions/{id}/finish", session_finish, methods=["POST"]),
        Route("/api/repo/tree", repo_tree, methods=["GET"]),
        Route("/api/repo/file", repo_file, methods=["GET"]),
        Route("/api/files", list_files, methods=["GET"]),
        Route("/api/search", search_text, methods=["GET"]),
        Route("/api/repo/changes", repo_changes, methods=["GET"]),
        Route("/api/repo/diff", repo_diff, methods=["GET"]),
        Route("/api/repo/turns", repo_turns, methods=["GET"]),
        Route("/api/ai", ai_status, methods=["GET"]),
        Route("/api/ai/hook", ai_hook, methods=["POST"]),
        Route("/api/ai/{term}/ask", ai_ask, methods=["POST"]),
        Route("/api/repo/log", repo_log, methods=["GET"]),
        Route("/api/repo/history", repo_history, methods=["GET"]),
        Route("/api/review/revert", review_revert, methods=["POST"]),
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
    app.state.credits = credits
    app.state.terms = terms
    app.state.git = git
    app.state.sessions = sessions
    return app
