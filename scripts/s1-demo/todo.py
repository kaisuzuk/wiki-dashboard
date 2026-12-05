"""小さな TODO 管理（S1 の動作確認用の架空のサンプル）。

使い方:
    python3 todo.py add "牛乳を買う"
    python3 todo.py list
    python3 todo.py done 1
"""

import json
import sys
from pathlib import Path

DATA = Path(__file__).with_name("todo.json")


def load() -> list[dict]:
    return json.loads(DATA.read_text(encoding="utf-8")) if DATA.exists() else []


def save(items: list[dict]) -> None:
    DATA.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def add(items: list[dict], title: str) -> list[dict]:
    return items + [{"title": title, "done": False}]


def done(items: list[dict], number: int) -> list[dict]:
    """number は一覧に出る番号（1 から数える）。"""
    out = [dict(i) for i in items]
    out[number]["done"] = True
    return out


def render(items: list[dict]) -> str:
    return "\n".join(f"{n}. [{'x' if i['done'] else ' '}] {i['title']}" for n, i in enumerate(items, 1))


def main(argv: list[str]) -> None:
    items = load()
    if argv[:1] == ["add"]:
        save(add(items, " ".join(argv[1:])))
    elif argv[:1] == ["done"]:
        save(done(items, int(argv[1])))
    print(render(load()))


if __name__ == "__main__":
    main(sys.argv[1:])
