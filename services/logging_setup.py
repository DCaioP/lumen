"""
Setup central de logging em formato JSON line para a Lumen.

Uso:
    from services.logging_setup import get_logger
    log = get_logger(__name__)
    log.info("dashboard.generated", extra={"score": 95, "provider": "anthropic"})

Saída (uma linha por evento):
    {"time":"2026-05-19T16:00:00Z","level":"INFO","logger":"app.main",
     "msg":"dashboard.generated","score":95,"provider":"anthropic"}
"""

from __future__ import annotations

import json
import logging
import os
import sys
from datetime import datetime, timezone


_LEVEL = os.getenv("LUMEN_LOG_LEVEL", "INFO").upper()


class _JsonFormatter(logging.Formatter):
    """Renderiza cada record como uma linha JSON, com extras inline."""

    # Campos que o logging adiciona ao record por padrão — não vão pro output.
    _STD_FIELDS = {
        "name", "msg", "args", "levelname", "levelno", "pathname", "filename",
        "module", "exc_info", "exc_text", "stack_info", "lineno", "funcName",
        "created", "msecs", "relativeCreated", "thread", "threadName",
        "processName", "process", "getMessage", "message", "taskName",
    }

    def format(self, record: logging.LogRecord) -> str:
        base = {
            "time": datetime.fromtimestamp(record.created, tz=timezone.utc)
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        extras = {
            k: v for k, v in record.__dict__.items()
            if k not in self._STD_FIELDS and not k.startswith("_")
        }
        if extras:
            base.update(extras)
        if record.exc_info:
            base["exc"] = self.formatException(record.exc_info)
        return json.dumps(base, ensure_ascii=False, default=str)


_configured = False


def _ensure_configured() -> None:
    global _configured
    if _configured:
        return
    root = logging.getLogger()
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(_JsonFormatter())
    root.handlers = [handler]
    root.setLevel(_LEVEL)

    # Libs que poluem o stream com I/O interno. Mantemos só WARNING+.
    for noisy in ("watchfiles", "watchfiles.main", "httpx", "httpcore",
                  "urllib3", "asyncio"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    _configured = True


def get_logger(name: str) -> logging.Logger:
    _ensure_configured()
    return logging.getLogger(name)
