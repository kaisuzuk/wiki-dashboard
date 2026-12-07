import asyncio

import pytest
from starlette.testclient import TestClient

from wikidash.app import create_app
from wikidash.config import Config, MirrorConfig

W = {"x-wikidash": "1"}


@pytest.fixture
def client(wiki, tmp_path):
    cfg = Config(wiki_root=wiki, port=8765, mirror=MirrorConfig(target=tmp_path / "od", delay_seconds=0.2))
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        yield c


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"
    assert "default-src 'self'" in r.headers["content-security-policy"]
    assert "frame-src http://localhost:* http://127.0.0.1:*" in r.headers["content-security-policy"]
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]


def test_tree(client):
    names = [e["name"] for e in client.get("/api/tree").json()["entries"]]
    assert "1_daily" in names and "99_secrets" not in names
    assert client.get("/api/tree", params={"dir": "../"}).status_code == 400


def test_read_and_write(client):
    f = client.get("/api/file", params={"path": "5_notes/設計メモ.md"}).json()
    r = client.put("/api/file", json={"path": f["path"], "text": "新しい本文\n", "baseHash": f["hash"]}, headers=W)
    assert r.status_code == 200
    stale = client.put("/api/file", json={"path": f["path"], "text": "古い版から\n", "baseHash": f["hash"]}, headers=W)
    assert stale.status_code == 409 and stale.json()["currentHash"] == r.json()["hash"]


def test_raw_serves_images_only(client, wiki):
    r = client.get("/api/raw", params={"path": "_images/画面構成.png"})
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert r.content == (wiki / "_images/画面構成.png").read_bytes()
    assert client.get("/api/raw", params={"path": "5_notes/設計メモ.md"}).status_code == 400
    assert client.get("/api/raw", params={"path": "_images/ない.png"}).status_code == 404
    assert client.get("/api/raw", params={"path": "../secret.png"}).status_code == 400
    assert client.get("/api/raw", params={"path": "99_secrets/x.png"}).status_code == 400


def test_raw_svg_is_sandboxed(client, wiki):
    (wiki / "_images/図.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>', encoding="utf-8")
    r = client.get("/api/raw", params={"path": "_images/図.svg"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("image/svg+xml")
    assert "sandbox" in r.headers.get_list("content-security-policy")


def test_write_requires_header_and_same_origin(client):
    body = {"path": "5_notes/x.md", "text": "x", "baseHash": None}
    assert client.put("/api/file", json=body).status_code == 403
    assert client.put("/api/file", json=body, headers={**W, "origin": "https://evil.example"}).status_code == 403
    assert client.put("/api/file", json=body, headers={**W, "origin": "http://localhost:8765"}).status_code == 200


def test_rejects_foreign_host(client):
    assert client.get("/api/health", headers={"host": "evil.example"}).status_code == 400


def test_mirror_run(client, tmp_path):
    r = client.post("/api/mirror/run", headers=W)
    assert r.status_code == 200
    assert (tmp_path / "od" / "1_daily/2026-W49/2026-12-04.md").is_file()


async def test_change_events_reach_subscribers(wiki, tmp_path):
    cfg = Config(wiki_root=wiki, port=8765)
    app = create_app(cfg, state_dir=tmp_path / "state")
    broker = app.state.broker
    async with app.router.lifespan_context(app):
        gen = broker.stream()
        assert (await anext(gen)).startswith(b"retry")
        await asyncio.sleep(0.3)
        (wiki / "5_notes/設計メモ.md").write_text("外部の変更\n", encoding="utf-8")
        target = "5_notes/設計メモ.md".encode()

        async def until_target():
            async for line in gen:
                if b'"files"' in line and target in line:
                    return line

        line = await asyncio.wait_for(until_target(), 5)
        await gen.aclose()
    assert line is not None


def test_home_files(client):
    files = {f["path"] for f in client.get("/api/home", params={"since": "2026-12-04"}).json()["files"]}
    assert "3_tasks/検索APIの改修.md" in files
    assert "2_projects/サンプル案件A/README.md" in files
    assert "2_projects/サンプル案件A/経緯.md" not in files
    assert "1_daily/2026-W49/2026-12-04.md" in files
    assert "1_daily/2026-W49/2026-12-03.md" not in files
    assert not any(p.startswith(("99_secrets", "5_notes", "1_daily/Weekly")) for p in files)


def test_app_files(wiki, tmp_path):
    static = tmp_path / "static"
    static.mkdir()
    (static / "manifest.webmanifest").write_text('{"name": "Wiki"}')
    (static / "icon-192.png").write_bytes(b"\x89PNG")
    cfg = Config(wiki_root=wiki, port=8765, mirror=MirrorConfig(target=tmp_path / "od"), static_dir=static)
    with TestClient(create_app(cfg, state_dir=tmp_path / "state"), base_url="http://localhost:8765") as c:
        r = c.get("/manifest.webmanifest")
        assert r.status_code == 200 and r.headers["content-type"].startswith("application/manifest+json")
        assert c.get("/icon-192.png").headers["content-type"] == "image/png"
        assert c.get("/icon-512.png").status_code == 404
        assert c.get("/index.html").status_code == 404
