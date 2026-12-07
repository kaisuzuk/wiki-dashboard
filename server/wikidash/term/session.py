"""疑似端末のセッション。

- プロセスはサーバーが持ち続ける。画面を再読み込みしても、つなぎ直すと続きから使える。
- 出力の最後の一定量を覚えておき、つないだときに送り直して画面を復元する。
- 起動できるのは設定ファイルの [[terminal]] にあるコマンドだけ。画面からはどれを使うか（id）しか選べない。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shutil
import signal
from collections.abc import Callable
from typing import Any

from ptyprocess import PtyProcess

from ..config import TermProfile

log = logging.getLogger(__name__)

SCROLLBACK = 1_000_000  # つなぎ直したときに送り直す出力の量（バイト）

Listener = Callable[[str, Any], None]  # ("out", bytes) / ("state", dict)


class Session:
    def __init__(self, profile: TermProfile, env: dict[str, str] | None = None):
        self.profile = profile
        self.env = env
        self.proc: PtyProcess | None = None
        self.buffer = bytearray()
        self.listeners: set[Listener] = set()
        self.started = False  # このサーバーで一度でも起動したか
        self.exit_code: int | None = None
        self.error: str | None = None
        self.size = (120, 30)
        self.once_args: tuple[str, ...] = ()  # 次の起動のときだけコマンド名のすぐ後ろに足す引数（最初の指示など）

    # --- 状態 ---
    @property
    def running(self) -> bool:
        return self.proc is not None

    def state(self) -> dict:
        return {
            "id": self.profile.id,
            "name": self.profile.name,
            "command": self.profile.command[0],
            "cwd": str(self.profile.cwd or ""),
            "available": self.available(),
            "running": self.running,
            "started": self.started,
            "exitCode": self.exit_code,
            "error": self.error,
        }

    def available(self) -> bool:
        return shutil.which(self.profile.command[0]) is not None

    def _emit(self, kind: str, data: Any) -> None:
        for fn in list(self.listeners):
            try:
                fn(kind, data)
            except Exception:  # 1つの画面の失敗でほかを止めない
                log.exception("term listener")

    # --- 起動と終了 ---
    def start(self, cols: int | None = None, rows: int | None = None) -> None:
        if self.proc is not None:
            return
        if cols and rows:
            self.size = (cols, rows)
        self.started = True
        self.exit_code = None
        self.error = None
        env = dict(self.env if self.env is not None else os.environ)
        env.update(TERM="xterm-256color", COLORTERM="truecolor")
        cwd = self.profile.cwd
        try:
            exe = shutil.which(self.profile.command[0])
            if exe is None:
                raise FileNotFoundError(self.profile.command[0])
            # 可変長の値を取るオプション（--add-dir など）に飲み込まれないよう、コマンド名のすぐ後ろに置く
            args, self.once_args = [exe, *self.once_args, *self.profile.command[1:]], ()
            self.proc = PtyProcess.spawn(args, cwd=str(cwd) if cwd else None,
                                         env=env, dimensions=(self.size[1], self.size[0]))
        except (OSError, FileNotFoundError) as e:
            self.proc = None
            self.error = "not_found" if isinstance(e, FileNotFoundError) else str(e)
            self._emit("state", self.state())
            return
        os.set_blocking(self.proc.fd, False)
        asyncio.get_running_loop().add_reader(self.proc.fd, self._on_readable)
        self.buffer = bytearray(b"\x1bc")  # 起動し直したとき、前の出力を画面から消す
        self._emit("out", b"\x1bc")
        self._emit("state", self.state())

    def _on_readable(self) -> None:
        proc = self.proc
        if proc is None:
            return
        try:
            data = os.read(proc.fd, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if not data:
            asyncio.get_running_loop().remove_reader(proc.fd)
            asyncio.ensure_future(self._reap(proc))
            return
        self._append(data)
        self._emit("out", data)

    def _append(self, data: bytes) -> None:
        self.buffer += data
        if len(self.buffer) > SCROLLBACK:
            cut = len(self.buffer) - SCROLLBACK
            nl = self.buffer.find(b"\n", cut)  # 行の途中から始めない
            del self.buffer[: nl + 1 if 0 <= nl < cut + 4096 else cut]

    async def _reap(self, proc: PtyProcess) -> None:
        code = await asyncio.to_thread(_wait, proc)
        with contextlib.suppress(OSError):
            proc.close(force=True)
        if self.proc is proc:
            self.proc = None
            self.exit_code = code
            self._emit("state", self.state())

    async def stop(self) -> None:
        proc = self.proc
        if proc is None:
            return
        with contextlib.suppress(OSError, ValueError):
            asyncio.get_running_loop().remove_reader(proc.fd)
        # 先に端末（マスター側）を閉じてから終わらせる。macOS では、読まれていない出力が残っていると
        # 子が終わりきらず、waitpid が戻らないため
        await asyncio.to_thread(_close, proc)
        await self._reap(proc)

    async def restart(self, cols: int | None = None, rows: int | None = None) -> None:
        await self.stop()
        self.start(cols, rows)

    # --- 入出力 ---
    def write(self, text: str) -> None:
        if self.proc is None:
            return
        data = text.encode("utf-8", "surrogateescape")
        try:
            while data:
                try:
                    n = os.write(self.proc.fd, data)
                except BlockingIOError:
                    break  # 端末側が詰まっているときは捨てる（貼り付けが大きすぎるとき）
                data = data[n:]
        except OSError:
            pass

    async def send(self, text: str, timeout: float = 20.0) -> bool:
        """長い文章も最後まで送る。端末側が詰まったら、読まれるのを待って続きを送る（貼り付け・報告の受け渡し）。"""
        if self.proc is None:
            return False
        data = text.encode("utf-8", "surrogateescape")
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout
        while data:
            try:
                n = os.write(self.proc.fd, data[:1024])
                data = data[n:]
            except BlockingIOError:
                if loop.time() > end:
                    return False
                await asyncio.sleep(0.02)
            except OSError:
                return False
        return True

    def resize(self, cols: int, rows: int) -> None:
        cols, rows = max(2, min(cols, 1000)), max(2, min(rows, 500))
        self.size = (cols, rows)
        if self.proc is not None:
            with contextlib.suppress(OSError):
                self.proc.setwinsize(rows, cols)


def _close(proc: PtyProcess) -> None:
    """端末を閉じ、SIGHUP→SIGCONT→SIGINT→SIGKILL の順に終わらせる（ptyprocess の close）。"""
    with contextlib.suppress(Exception):
        proc.close(force=True)
    with contextlib.suppress(Exception):
        if proc.isalive():
            proc.kill(signal.SIGKILL)


def _wait(proc: PtyProcess) -> int | None:
    try:
        return proc.wait()
    except Exception:
        return proc.exitstatus


class TermManager:
    def __init__(self, profiles: tuple[TermProfile, ...], env: dict[str, str] | None = None):
        self.sessions = {p.id: Session(p, env) for p in profiles}

    def list(self) -> list[dict]:
        return [s.state() for s in self.sessions.values()]

    def get(self, sid: str) -> Session | None:
        return self.sessions.get(sid)

    def add(self, profile: TermProfile, env: dict[str, str] | None = None, once_args: tuple[str, ...] = ()) -> Session:
        """子セッションのターミナルを足す（起動はタブを開いたとき）。once_args は最初の起動のときだけ足す。"""
        s = self.sessions.get(profile.id)
        if s is None:
            s = self.sessions[profile.id] = Session(profile, env)
            s.once_args = once_args
        return s

    async def remove(self, sid: str) -> None:
        s = self.sessions.pop(sid, None)
        if s is not None:
            with contextlib.suppress(Exception):
                await s.stop()

    async def close(self) -> None:
        for s in self.sessions.values():
            with contextlib.suppress(Exception):
                await s.stop()
