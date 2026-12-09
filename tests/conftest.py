import shutil
from pathlib import Path

import pytest

FIXTURE = Path(__file__).parent / "fixtures" / "wiki"


@pytest.fixture
def wiki(tmp_path: Path) -> Path:
    root = tmp_path / "wiki"
    shutil.copytree(FIXTURE, root)
    return root


@pytest.fixture(autouse=True)
def sessions_dir(tmp_path: Path, monkeypatch) -> Path:
    """Wiki の外の AI の作業記録の置き場所（テストでは本物の場所を見ない）"""
    d = tmp_path / "sessions"
    monkeypatch.setenv("WIKIDASH_SESSIONS", str(d))
    return d
