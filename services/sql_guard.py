"""
Validação de SQL para o endpoint /api/data/query.

A Lumen aceita queries vindas de dashboards (que são código gerado por LLM e
servido em iframe — pode ser comprometido). Por isso o guard é estrito:

  - Só SELECT/WITH (read-only).
  - Sem DDL/DML (DROP, DELETE, INSERT, UPDATE, ALTER, CREATE, MERGE, TRUNCATE,
    GRANT, REVOKE, EXEC, EXECUTE).
  - Apenas um statement por request (sem ';' interno).
  - Tamanho razoável (10k chars).

Falhar fechado: qualquer dúvida, levanta `SqlGuardError`.
"""

from __future__ import annotations

import re


class SqlGuardError(ValueError):
    """Levantado quando a query viola alguma regra do guard."""


_MIN_LEN = 6           # "SELECT" tem 6 chars
_MAX_LEN = 10_000

# Palavras-chave proibidas em QUALQUER posição (não só como primeiro token,
# pra cobrir `; DROP TABLE` no meio de uma query).
_FORBIDDEN_RE = re.compile(
    r"\b(?:DROP|TRUNCATE|DELETE|INSERT|UPDATE|ALTER|CREATE|MERGE|"
    r"GRANT|REVOKE|EXEC|EXECUTE|REPLACE|RENAME|CALL)\b",
    re.IGNORECASE,
)

_FIRST_TOKEN_RE = re.compile(r"^\s*([A-Za-z]+)")


def validate_query(query: str) -> str:
    """
    Valida e devolve a query normalizada (strip).
    Levanta `SqlGuardError` em qualquer violação.
    """
    if not isinstance(query, str):
        raise SqlGuardError("query deve ser string")

    q = query.strip()
    if not q:
        raise SqlGuardError("query vazia")
    if len(q) < _MIN_LEN:
        raise SqlGuardError(f"query muito curta (mín {_MIN_LEN} chars)")
    if len(q) > _MAX_LEN:
        raise SqlGuardError(f"query muito longa (máx {_MAX_LEN} chars)")

    match = _FIRST_TOKEN_RE.match(q)
    if not match:
        raise SqlGuardError("não foi possível extrair o primeiro token")
    head = match.group(1).upper()
    if head not in {"SELECT", "WITH"}:
        raise SqlGuardError(f"apenas SELECT ou WITH são aceitos (recebido: {head})")

    if _FORBIDDEN_RE.search(q):
        forbidden = _FORBIDDEN_RE.search(q).group(0).upper()
        raise SqlGuardError(f"palavra-chave proibida detectada: {forbidden}")

    # Múltiplos statements: tolera ';' apenas como terminador final.
    if ";" in q.rstrip(";"):
        raise SqlGuardError("apenas um statement por request é permitido")

    return q.rstrip(";").strip()
