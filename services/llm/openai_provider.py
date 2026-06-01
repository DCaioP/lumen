"""
OpenAIProvider — implementa LLMProvider usando o SDK `openai`.

Mesma estratégia da Anthropic: força structured output via tool calling
(`tool_choice` apontando para `submit_dashboard`). O SDK devolve `tool_calls[0]
.function.arguments` como string JSON validada contra o schema da tool — bem
mais robusto que `response_format=json_object` quando os valores contêm
HTML/JS multi-linha.
"""

from __future__ import annotations

import json
import os

import openai

from .base import LLMError, LLMProvider
from .spec import DashboardSpec, GenerationResult, LLMUsage, QueryPlanResult


_DEFAULT_MODEL = "gpt-4o"
_MAX_TOKENS = int(os.getenv("LUMEN_MAX_TOKENS", "16000"))

_TOOL_NAME = "submit_dashboard"
_TOOL_SCHEMA = {
    "type": "function",
    "function": {
        "name": _TOOL_NAME,
        "description": (
            "Submete o dashboard gerado. Use SEMPRE para entregar o resultado. "
            "Cada valor em `files` deve ser o conteúdo COMPLETO do arquivo."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "project_name": {
                    "type": "string",
                    "description": "Nome do projeto em kebab-case",
                },
                "description": {"type": "string"},
                "files": {
                    "type": "object",
                    "description": "Mapa {caminho-relativo: conteúdo}. Obrigatório 'index.html'.",
                    "additionalProperties": {"type": "string"},
                },
            },
            "required": ["project_name", "description", "files"],
        },
    },
}


class OpenAIProvider(LLMProvider):
    name = "openai"
    default_model = _DEFAULT_MODEL

    def __init__(self, api_key: str | None = None, model: str | None = None):
        api_key = api_key or os.getenv("OPENAI_API_KEY")
        if not api_key:
            raise LLMError("OPENAI_API_KEY não configurada")
        self._client = openai.OpenAI(api_key=api_key)
        self.model = model or os.getenv("LLM_MODEL") or _DEFAULT_MODEL

    def generate_dashboard(
        self,
        user_prompt: str,
        system_prompt: str,
        schema_hints: list[str] | None = None,
        validated_queries: list[dict] | None = None,
    ) -> GenerationResult:
        full_system = system_prompt
        if schema_hints:
            full_system += "\n\n## Schema do banco (use estes nomes reais):\n" + \
                "\n".join(f"- {h}" for h in schema_hints)
        if validated_queries:
            from .anthropic_provider import _format_validated_queries_block
            full_system += _format_validated_queries_block(validated_queries)
        full_system += (
            "\n\nPara entregar o resultado, chame a function "
            "`submit_dashboard`. Não responda em texto puro."
        )

        response = self._client.chat.completions.create(
            model=self.model,
            max_tokens=_MAX_TOKENS,
            tools=[_TOOL_SCHEMA],
            tool_choice={"type": "function", "function": {"name": _TOOL_NAME}},
            messages=[
                {"role": "system", "content": full_system},
                {"role": "user", "content": _wrap_user_prompt(user_prompt)},
            ],
        )

        choice = response.choices[0]
        if choice.finish_reason == "length":
            raise LLMError(
                f"Resposta truncada por max_tokens={_MAX_TOKENS}. "
                "Aumente via env LUMEN_MAX_TOKENS."
            )

        tool_calls = choice.message.tool_calls or []
        if not tool_calls:
            raise LLMError("OpenAI não chamou a function submit_dashboard")
        args_raw = tool_calls[0].function.arguments
        try:
            data = json.loads(args_raw)
        except json.JSONDecodeError as exc:
            raise LLMError(f"Function arguments inválidos da OpenAI: {exc}")
        try:
            spec = DashboardSpec(**data)
        except Exception as exc:
            raise LLMError(f"DashboardSpec inválido vindo do LLM: {exc}")

        usage = LLMUsage(
            provider=self.name,
            model=self.model,
            tokens_in=getattr(response.usage, "prompt_tokens", 0) or 0,
            tokens_out=getattr(response.usage, "completion_tokens", 0) or 0,
        )
        return GenerationResult(spec=spec, usage=usage)

    def propose_queries(
        self,
        user_prompt: str,
        schema_hints: list[str] | None = None,
        max_queries: int = 4,
    ) -> QueryPlanResult:
        # OpenAI ainda não implementa o plano faseado. Quem precisar usa Anthropic.
        # Em vez de quebrar a interface, levantamos uma LLMError clara.
        raise LLMError(
            "propose_queries ainda não está implementado no OpenAIProvider. "
            "Use LLM_PROVIDER=anthropic para a fase de validação SQL."
        )

    def fix_query(
        self,
        user_prompt: str,
        source: str,
        failed_sql: str,
        error: str,
        schema_hints: list[str] | None = None,
        available_tables: list[str] | None = None,
    ) -> QueryPlanResult:
        raise LLMError(
            "fix_query ainda não está implementado no OpenAIProvider. "
            "Use LLM_PROVIDER=anthropic."
        )

    def describe_tables(self, user_prompt: str, tables: list[dict]):
        raise LLMError(
            "describe_tables ainda não está implementado no OpenAIProvider. "
            "Use LLM_PROVIDER=anthropic para a tela de discovery."
        )

    def health_check(self) -> dict:
        try:
            self._client.chat.completions.create(
                model=self.model,
                max_tokens=1,
                messages=[{"role": "user", "content": "ok"}],
            )
            return {"ok": True, "message": "Operacional", "model": self.model}
        except Exception as exc:
            return {"ok": False, "message": str(exc), "model": self.model}


def _wrap_user_prompt(user_prompt: str) -> str:
    return (
        f"Pedido do usuário:\n\n{user_prompt.strip()}\n\n"
        "Gere o dashboard chamando a function `submit_dashboard`."
    )
