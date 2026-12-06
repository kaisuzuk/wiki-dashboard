import sys
import time

import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from wikidash.app import create_app
from wikidash.config import Config, TermProfile, load

ORIGIN = {"origin": "http://localhost:8765"}
ECHO = "import sys\nprint('ready', flush=True)\nfor line in sys.stdin:\n    print('got:' + line.strip(), flush=True)\n"


@pytest.fixture
def client(wiki, tmp_path):
    cfg = Config(wiki_root=wiki, port=8765, terminals=(
        TermProfile("echo", "Echo", (sys.executable, "-u", "-c", ECHO), wiki),
        TermProfile("none", "None", ("wikidash-no-such-command",), wiki),
    ))
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        yield c


def read_until(ws, needle: str, limit: int = 50) -> str:
    out = ""
    for _ in range(limit):
        msg = ws.receive()
        if msg.get("bytes"):
            out += msg["bytes"].decode("utf-8", "replace")
            if needle in out:
                return out
    raise AssertionError(f"{needle!r} not in {out!r}")


def test_list(client):
    items = client.get("/api/terminals").json()["terminals"]
    assert [(t["id"], t["available"]) for t in items] == [("echo", True), ("none", False)]


def test_start_input_and_replay(client):
    with client.websocket_connect("/api/terminals/echo?cols=80&rows=24", headers=ORIGIN) as ws:
        assert ws.receive_json()["t"] == "state"
        read_until(ws, "ready")
        ws.send_json({"t": "in", "d": "こんにちは\r"})
        read_until(ws, "got:こんにちは")
    # つなぎ直すと、これまでの出力が送り直される（プロセスは動いたまま）
    with client.websocket_connect("/api/terminals/echo?cols=80&rows=24", headers=ORIGIN) as ws:
        st = ws.receive_json()
        assert st["running"] is True
        assert "got:こんにちは" in read_until(ws, "got:こんにちは")
        ws.send_json({"t": "restart", "cols": 80, "rows": 24})
        read_until(ws, "ready")
    assert client.get("/api/terminals").json()["terminals"][0]["running"] is True


def test_missing_command_is_reported(client):
    with client.websocket_connect("/api/terminals/none", headers=ORIGIN) as ws:
        st = ws.receive_json()
        assert st["available"] is False and st["running"] is False
        ws.send_json({"t": "start"})
        st = ws.receive_json()
        assert st["error"] == "not_found"


def test_rejects_other_origin_and_unknown_id(client):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/terminals/echo", headers={"origin": "http://evil.example"}) as ws:
            ws.receive()
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/terminals/../echo", headers=ORIGIN) as ws:
            ws.receive()
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/terminals/sh", headers=ORIGIN) as ws:
            ws.receive()


def test_config_terminals(wiki, tmp_path):
    cfg = tmp_path / "c.toml"
    cfg.write_text(f'[wiki]\nroot = "{wiki}"\n[[terminal]]\nname = "Claude Code"\ncommand = ["claude", "--continue"]\n', encoding="utf-8")
    c = load(["--config", str(cfg)])
    assert c.term_profiles() == (TermProfile("claude", "Claude Code", ("claude", "--continue"), wiki),)
    cfg.write_text(f'[wiki]\nroot = "{wiki}"\n', encoding="utf-8")
    assert [p.id for p in load(["--config", str(cfg)]).term_profiles()] == ["claude", "copilot"]


def test_stop_ends_process_that_ignores_hup_and_keeps_writing(wiki):
    """SIGHUP を無視して出力し続けるプロセスも、止めると終わる（作業を閉じる・起動し直す）。"""
    import asyncio

    from wikidash.term.session import Session

    noisy = "import signal, sys\nsignal.signal(signal.SIGHUP, signal.SIG_IGN)\nwhile True:\n    sys.stdout.write('x' * 4096)\n"

    async def run():
        s = Session(TermProfile("noisy", "Noisy", (sys.executable, "-u", "-c", noisy), wiki))
        s.start(80, 24)
        await asyncio.sleep(0.3)
        t0 = time.monotonic()
        await asyncio.wait_for(s.stop(), 10)
        return time.monotonic() - t0, s.running

    took, running = asyncio.run(run())
    assert not running and took < 8


SLOW = ("import sys, time, tty\ntty.setraw(0)\nprint('ready', flush=True)\ntime.sleep(0.5)\n"
        "n = 0\nwhile n < 48002:\n    n += len(sys.stdin.buffer.read1(4096))\nprint('total', n, flush=True)\n")


def test_send_long_text_to_slow_reader(wiki, tmp_path):
    """読む側が遅くても、長い文章（報告の受け渡し）を最後まで送る"""
    import asyncio
    from wikidash.term.session import Session
    s = Session(TermProfile("slow", "Slow", (sys.executable, "-u", "-c", SLOW), wiki))

    async def run():
        s.start()
        await asyncio.sleep(0.3)
        ok = await s.send("あ" * 16000 + "xx")  # 48002 バイト
        for _ in range(100):
            if b"total 48002" in bytes(s.buffer):
                break
            await asyncio.sleep(0.05)
        await s.stop()
        return ok

    assert asyncio.run(run())
    assert b"total 48002" in bytes(s.buffer)
