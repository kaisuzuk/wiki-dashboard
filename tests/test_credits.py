import asyncio
import json
import sys

from starlette.testclient import TestClient

from wikidash.app import create_app
from wikidash.config import Config, _credits
from wikidash.credits import CreditSource, Credits, Unavailable, fetch, parse_usage

W = {"x-wikidash": "1"}


def test_parse_usage_reads_only_numbers():
    u = parse_usage(json.dumps({"used": 30, "limit": 300, "unit": "回", "resets": "2026-12-31", "token": "xxx", "body": "secret"}))
    assert (u.percent, u.used, u.limit, u.unit, u.resets) == (10.0, 30, 300, "回", "2026-12-31")
    assert parse_usage('{"percent": 42.25}').percent == 42.2
    for bad in ("not json", "[]", '{"limit": 10}', '{"used": "a"}', '{"percent": true}'):
        try:
            parse_usage(bad)
        except Unavailable as e:
            assert e.reason == "format"
        else:
            raise AssertionError(bad)


def run(coro):
    return asyncio.run(coro)


def test_fetch_kinds(tmp_path):
    f = tmp_path / "u.json"
    f.write_text('{"percent": 5}', encoding="utf-8")
    assert run(fetch(CreditSource("c", "C", "file", file=f))).percent == 5
    ok = CreditSource("c", "C", "command", command=(sys.executable, "-c", "print('{\"used\": 1, \"limit\": 4}')"))
    assert run(fetch(ok)).percent == 25

    def reason(src):
        try:
            run(fetch(src))
        except Unavailable as e:
            return e.reason
        return None

    assert reason(CreditSource("c", "C")) == "unset"
    assert reason(CreditSource("c", "C", "file", file=tmp_path / "none.json")) == "not_found"
    assert reason(CreditSource("c", "C", "command", command=("wikidash-no-such-command",))) == "not_found"
    assert reason(CreditSource("c", "C", "command", command=(sys.executable, "-c", "import sys; sys.exit(3)"))) == "failed"


def test_failure_does_not_leak_or_raise():
    sent = []

    async def boom(_src):
        raise RuntimeError("Bearer secret-token")

    c = Credits((CreditSource("claude", "Claude", "command", command=("x",)),), sent.append, boom)
    st = run(c.refresh())
    item = st["items"][0]
    assert item["ok"] is False and item["reason"] == "取得中にエラーが起きました"
    assert "secret" not in json.dumps(st) and sent[0]["type"] == "credits"


def test_config_credit_entries(tmp_path):
    out = _credits([{"id": "copilot", "command": ["~/bin/usage", "--json"]}, {"id": "other", "name": "Other", "file": str(tmp_path / "a.json")}])
    by = {s.id: s for s in out}
    assert by["claude"].kind == "none"
    assert by["copilot"].kind == "command" and by["copilot"].name == "Copilot" and not by["copilot"].command[0].startswith("~")
    assert by["other"].kind == "file"


def test_api(wiki):
    app = create_app(Config(wiki_root=wiki))
    with TestClient(app) as client:
        st = client.get("/api/credits").json()
        assert [i["name"] for i in st["items"]] == ["Claude", "Copilot"]
        r = client.post("/api/credits/refresh", headers=W).json()
        assert all(not i["ok"] and i["reason"] == "取り方が設定されていません" for i in r["items"])
