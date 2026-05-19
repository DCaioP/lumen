"""
Helpers de segurança usados pela API.

Crítico: `safe_join` impede que um path vindo do usuário (via URL `{path:path}`)
escape do diretório base. Não confiamos em regex — resolvemos para absoluto e
checamos prefixo.
"""

from __future__ import annotations

from pathlib import Path


class UnsafePathError(ValueError):
    """Levantada quando o path resolve para fora do base."""


def safe_join(base: Path | str, user_path: str) -> Path:
    """
    Junta `base` + `user_path`, resolve symlinks, e garante que o resultado
    esteja dentro de `base`. Levanta `UnsafePathError` em qualquer escape.
    """
    base_p = Path(base).resolve()
    if not base_p.exists() or not base_p.is_dir():
        raise UnsafePathError(f"base inexistente ou não é diretório: {base_p}")

    candidate = (base_p / user_path).resolve()
    if not candidate.is_relative_to(base_p):
        raise UnsafePathError(f"path traversal bloqueado: {user_path}")
    return candidate
