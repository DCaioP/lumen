"""
AnthropicProvider — implementa LLMProvider usando o SDK `anthropic`.

Estratégia:
- O system prompt (conteúdo do dashboard_agent.md + schema_hints) vai em blocos
  separados com `cache_control: {"type": "ephemeral"}` para que o cache da
  Anthropic seja efetivo entre chamadas consecutivas.
- Para garantir output estrutural, **forçamos tool use**: declaramos a tool
  `submit_dashboard` com o schema da DashboardSpec e usamos
  `tool_choice={"type": "tool", "name": "submit_dashboard"}`. O SDK devolve
  o input da tool como dict Python já parseado — eliminamos o passo frágil
  de `json.loads` em strings que contêm HTML/JS/CSS com newlines literais.
- Se o modelo ainda assim devolver texto puro (ex: erro de extended thinking),
  fazemos fallback para parser tolerante baseado em regex.
"""

from __future__ import annotations

import json
import os
import re

import anthropic

from .base import LLMError, LLMProvider
from .spec import DashboardSpec, GenerationResult, LLMUsage


_DEFAULT_MODEL = "claude-sonnet-4-5"
# Dashboards costumam pesar 10-30k tokens de output (HTML + JS + backend).
# 16k era apertado; 32k dá margem. Ajustável via LUMEN_MAX_TOKENS.
_MAX_TOKENS = int(os.getenv("LUMEN_MAX_TOKENS", "32000"))

_TOOL_NAME = "submit_dashboard"
_TOOL_SCHEMA = {
    "name": _TOOL_NAME,
    "description": (
        "Submete o dashboard gerado. Use SEMPRE para entregar o resultado "
        "ao invés de responder em texto. Cada valor em `files` deve ser "
        "o conteúdo COMPLETO do arquivo (Anthropic faz o escape JSON "
        "automaticamente — você não precisa escapar newlines manualmente)."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "project_name": {
                "type": "string",
                "description": "Nome do projeto em kebab-case (a-z, 0-9, '-')",
            },
            "description": {
                "type": "string",
                "description": "Breve descrição do dashboard gerado",
            },
            "files": {
                "type": "object",
                "description": (
                    "Mapa {caminho-relativo: conteúdo}. Obrigatório conter "
                    "'index.html' na raiz. Sem path traversal ('..')."
                ),
                "additionalProperties": {"type": "string"},
            },
        },
        "required": ["project_name", "description", "files"],
    },
}

_JSON_BLOCK_RE = re.compile(r"\{[\s\S]*\}")


class AnthropicProvider(LLMProvider):
    name = "anthropic"
    default_model = _DEFAULT_MODEL

    def __init__(self, api_key: str | None = None, model: str | None = None):
        api_key = api_key or os.getenv("ANTHROPIC_API_KEY")
        if not api_key:
            raise LLMError("ANTHROPIC_API_KEY não configurada")
        self._client = anthropic.Anthropic(api_key=api_key)
        self.model = model or os.getenv("LLM_MODEL") or _DEFAULT_MODEL

    # ---- public API ----------------------------------------------------

    def generate_dashboard(
        self,
        user_prompt: str,
        system_prompt: str,
        schema_hints: list[str] | None = None,
    ) -> GenerationResult:
        system_blocks = self._build_system_blocks(system_prompt, schema_hints)
        user_content = _wrap_user_prompt(user_prompt)

        # Streaming é exigido pelo SDK quando max_tokens é alto (>10min ETA).
        # Não expomos os deltas — só consolidamos a mensagem final, idêntica
        # ao retorno do `messages.create`, e extraímos o tool_use dela.
        with self._client.messages.stream(
            model=self.model,
            max_tokens=_MAX_TOKENS,
            system=system_blocks,
            messages=[{"role": "user", "content": user_content}],
            tools=[_TOOL_SCHEMA],
            tool_choice={"type": "tool", "name": _TOOL_NAME},
        ) as stream:
            response = stream.get_final_message()

        _raise_if_truncated(response)
        spec_data = _extract_tool_input(response)
        try:
            spec = DashboardSpec(**spec_data)
        except Exception as exc:
            raise LLMError(f"DashboardSpec inválido vindo do LLM: {exc}")

        usage = LLMUsage(
            provider=self.name,
            model=self.model,
            tokens_in=getattr(response.usage, "input_tokens", 0) or 0,
            tokens_out=getattr(response.usage, "output_tokens", 0) or 0,
            cache_read_tokens=getattr(response.usage, "cache_read_input_tokens", 0) or 0,
            cache_write_tokens=getattr(response.usage, "cache_creation_input_tokens", 0) or 0,
        )
        return GenerationResult(spec=spec, usage=usage)

    def health_check(self) -> dict:
        try:
            self._client.messages.create(
                model=self.model,
                max_tokens=1,
                messages=[{"role": "user", "content": "ok"}],
            )
            return {"ok": True, "message": "Operacional", "model": self.model}
        except Exception as exc:
            return {"ok": False, "message": str(exc), "model": self.model}

    # ---- helpers -------------------------------------------------------

    def _build_system_blocks(
        self, system_prompt: str, schema_hints: list[str] | None
    ) -> list[dict]:
        blocks: list[dict] = [
            {
                "type": "text",
                "text": system_prompt,
                "cache_control": {"type": "ephemeral"},
            }
        ]
        if schema_hints:
            blocks.append(
                {
                    "type": "text",
                    "text": "\n\n## Schema do banco (use estes nomes reais):\n"
                            + "\n".join(f"- {h}" for h in schema_hints),
                    "cache_control": {"type": "ephemeral"},
                }
            )
        blocks.append({
            "type": "text",
            "text": (
                "Para entregar o resultado, chame a tool `submit_dashboard`. "
                "Não responda em texto puro."
            ),
        })
        return blocks


# ---- module-level helpers ---------------------------------------------

def _wrap_user_prompt(user_prompt: str) -> str:
    return (
        f"Pedido do usuário:\n\n{user_prompt.strip()}\n\n"
        "Gere o dashboard chamando a tool `submit_dashboard`."
    )


def _raise_if_truncated(response) -> None:
    """Detecta truncamento por max_tokens e dá erro claro ao invés de cair em parse."""
    reason = getattr(response, "stop_reason", None)
    if reason == "max_tokens":
        raise LLMError(
            f"Resposta truncada por max_tokens={_MAX_TOKENS}. "
            "Aumente via env LUMEN_MAX_TOKENS ou simplifique o pedido."
        )


def _extract_tool_input(response) -> dict:
    """Pega o input do bloco tool_use 'submit_dashboard'. Fallback para texto puro."""
    for block in response.content:
        if getattr(block, "type", None) == "tool_use" and block.name == _TOOL_NAME:
            inp = block.input
            if not isinstance(inp, dict):
                raise LLMError(f"tool_use.input não é dict: {type(inp).__name__}")
            return inp

    # Fallback: o modelo respondeu em texto, tenta parsear (raro com tool_choice forçada).
    text = next(
        (b.text for b in response.content if getattr(b, "type", None) == "text"),
        "",
    )
    if not text:
        raise LLMError("Resposta da Anthropic sem tool_use nem texto utilizável")
    return _parse_dict_from_text(text)


def _parse_dict_from_text(raw: str) -> dict:
    """Fallback de último recurso para JSON em texto. Não é o caminho feliz."""
    candidates: list[str] = [raw.strip()]
    match = _JSON_BLOCK_RE.search(raw)
    if match and match.group(0) not in candidates:
        candidates.append(match.group(0))

    last_err: Exception | None = None
    for candidate in candidates:
        try:
            data = json.loads(candidate)
            if isinstance(data, dict):
                return data
        except Exception as exc:
            last_err = exc
    raise LLMError(f"Falha ao parsear DashboardSpec do output do LLM: {last_err}")
