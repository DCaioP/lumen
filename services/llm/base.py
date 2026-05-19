"""Interface abstrata dos providers de LLM."""

from __future__ import annotations

from abc import ABC, abstractmethod

from .spec import GenerationResult


class LLMError(RuntimeError):
    """Erro de comunicação ou de output inválido vindo do LLM."""


class LLMProvider(ABC):
    """
    Contrato mínimo de um provedor de LLM para o Lumen.

    Implementações concretas: AnthropicProvider, OpenAIProvider.
    """

    name: str = "abstract"
    default_model: str = ""

    @abstractmethod
    def generate_dashboard(
        self,
        user_prompt: str,
        system_prompt: str,
        schema_hints: list[str] | None = None,
    ) -> GenerationResult:
        """
        Gera o dashboard a partir do prompt do usuário.

        - `user_prompt`: pedido em linguagem natural.
        - `system_prompt`: conteúdo de prompts/dashboard_agent.md.
        - `schema_hints`: linhas opcionais descrevendo tabelas reais do banco
          a serem coladas no system prompt (resultado do schema-awareness).
        """

    @abstractmethod
    def health_check(self) -> dict:
        """Retorna {'ok': bool, 'message': str, 'model': str}. Não levanta."""
