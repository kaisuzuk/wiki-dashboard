"""HTTP サーバー本体。API は /api/ 配下、それ以外は web/static を配信する。"""

from __future__ import annotations

import json
import mimetypes
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import __version__
from .config import Config

# 画面は自前の資源だけを読み込む
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data:; connect-src 'self'")


def make_handler(config: Config) -> type[BaseHTTPRequestHandler]:
    static_root = config.static_dir.resolve()

    class Handler(BaseHTTPRequestHandler):
        server_version = f"wikidash/{__version__}"

        # --- 振り分け ---
        def do_GET(self) -> None:  # noqa: N802
            path = urlsplit(self.path).path
            if path.startswith("/api/"):
                self._api_get(path)
            else:
                self._static(path)

        def _api_get(self, path: str) -> None:
            if path == "/api/health":
                self._json(HTTPStatus.OK, {
                    "status": "ok",
                    "version": __version__,
                    "wikiConfigured": config.wiki_root is not None,
                })
            else:
                self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})

        # --- 静的ファイル ---
        def _static(self, path: str) -> None:
            rel = unquote(path).lstrip("/") or "index.html"
            target = (static_root / rel).resolve()
            if not target.is_relative_to(static_root) or not target.is_file():
                self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})
                return
            body = target.read_bytes()
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype == "application/javascript":
                ctype += "; charset=utf-8"
            self._send(HTTPStatus.OK, body, ctype)

        # --- 応答 ---
        def _json(self, status: HTTPStatus, data: dict) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self._send(status, body, "application/json; charset=utf-8")

        def _send(self, status: HTTPStatus, body: bytes, ctype: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Security-Policy", CSP)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

    return Handler


def make_server(config: Config) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((config.host, config.port), make_handler(config))


def serve(config: Config) -> None:
    httpd = make_server(config)
    host, port = httpd.server_address[:2]
    print(f"wikidash {__version__}: http://localhost:{port}/  (wiki: {config.wiki_root or '未指定'})")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
