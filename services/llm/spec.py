"""
Contratos Pydantic da camada de LLM.

`DashboardSpec` é o **contrato único** que:
  1) o provider deve produzir (valida o JSON retornado pelo LLM);
  2) o QualityAccuracyService valida em seguida por conteúdo.

Manter um schema só evita o "jogo de telefone" entre LLM, engine e QA.
"""

from __future__ import annotations

import re
from pydantic import BaseModel, Field, field_validator


_PROJECT_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9\-]{1,63}$")


class DashboardSpec(BaseModel):
    """JSON estruturado que o LLM deve produzir."""

    project_name: str = Field(..., description="Nome em kebab-case do projeto gerado")
    description: str = Field(..., description="Breve descrição do dashboard")
    files: dict[str, str] = Field(
        ..., description="Mapa {caminho-relativo: conteúdo} dos arquivos gerados"
    )

    @field_validator("project_name")
    @classmethod
    def _validate_kebab(cls, v: str) -> str:
        if not _PROJECT_NAME_RE.fullmatch(v):
            raise ValueError(
                f"project_name '{v}' fora do padrão kebab-case (a-z0-9 e '-')"
            )
        return v

    @field_validator("files")
    @classmethod
    def _validate_files(cls, v: dict[str, str]) -> dict[str, str]:
        if not v:
            raise ValueError("'files' não pode ser vazio")
        if "index.html" not in v:
            raise ValueError("'files' deve conter 'index.html' na raiz")
        for path in v.keys():
            if ".." in path.split("/"):
                raise ValueError(f"path traversal proibido: {path}")
            if path.startswith("/"):
                raise ValueError(f"path absoluto proibido: {path}")
        return v


class LLMUsage(BaseModel):
    """Métricas de uso de um único call. Compartilhada entre providers."""
    provider: str
    model: str
    tokens_in: int = 0
    tokens_out: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0


class GenerationResult(BaseModel):
    """Retorno padronizado do provider para o engine consumir."""
    spec: DashboardSpec
    usage: LLMUsage
