import logging

import uvicorn

from . import __version__
from .app import create_app
from .config import load


def main() -> None:
    config = load()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    print(f"wikidash {__version__}: http://localhost:{config.port}/  (wiki: {config.wiki_root})")
    uvicorn.run(
        create_app(config),
        host=config.host,
        port=config.port,
        log_level="warning",
        loop="uvloop",
        http="httptools",
        ws="websockets-sansio",
        timeout_graceful_shutdown=3,  # 変更通知（SSE）やターミナルがつながったままでも、止めるときは3秒で切る
    )


if __name__ == "__main__":
    main()
