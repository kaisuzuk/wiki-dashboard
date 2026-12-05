"""ターミナル：設定ファイルで決めたコマンドを疑似端末で動かし、WebSocket で画面とつなぐ。"""

from .session import Session, TermManager

__all__ = ["Session", "TermManager"]
