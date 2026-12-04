import json
import threading
import unittest
import urllib.error
import urllib.request

from server.wikidash.app import make_server
from server.wikidash.config import Config


class AppTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = make_server(Config(wiki_root=None, port=0))
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def get(self, path):
        try:
            with urllib.request.urlopen(self.base + path) as res:
                return res.status, res.headers, res.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_health(self):
        status, _, body = self.get("/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["status"], "ok")

    def test_index(self):
        status, headers, body = self.get("/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers["Content-Type"])
        self.assertIn("default-src 'self'", headers["Content-Security-Policy"])
        self.assertIn("Wiki ダッシュボード", body.decode("utf-8"))

    def test_path_traversal(self):
        status, _, _ = self.get("/../../README.md")
        self.assertEqual(status, 404)
        status, _, _ = self.get("/%2e%2e/%2e%2e/README.md")
        self.assertEqual(status, 404)

    def test_unknown_api(self):
        status, _, _ = self.get("/api/nothing")
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main()
