"""Interface abstrata dos providers de LLM."""

from __future__ import annotations

from abc import ABC, abstractmethod

from .spec import GenerationResult, QueryPlanResult, TableBriefsResult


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
        validated_queries: list[dict] | None = None,
    ) -> GenerationResult:
        """
        Gera o dashboard a partir do prompt do usuário.

        - `user_prompt`: pedido em linguagem natural.
        - `system_prompt`: conteúdo de prompts/dashboard_agent.md.
        - `schema_hints`: linhas opcionais descrevendo tabelas reais do banco
          a serem coladas no system prompt (resultado do schema-awareness).
        - `validated_queries`: SELECTs já executados com sucesso na fase de
          validação. Quando presente, o LLM DEVE reutilizar essas queries no
          dashboard em vez de gerar SQL do zero.
        """

    @abstractmethod
    def propose_queries(
        self,
        user_prompt: str,
        schema_hints: list[str] | None = None,
        max_queries: int = 4,
    ) -> QueryPlanResult:
        """
        Fase 1 do fluxo faseado: pede ao LLM apenas as SELECTs que ele usaria,
        sem gerar o dashboard inteiro. Output é validado executando contra o
        banco com row limit. Chamada barata (poucos tokens).
        - `max_queries`: número exato de SELECTs que o LLM deve propor (1-6).
        """

    @abstractmethod
    def fix_query(
        self,
        user_prompt: str,
        source: str,
        failed_sql: str,
        error: str,
        schema_hints: list[str] | None = None,
        available_tables: list[str] | None = None,
    ) -> QueryPlanResult:
        """
        Pede ao LLM pra corrigir uma SELECT que falhou. Recebe a SQL original
        e o erro retornado pelo banco; deve devolver UMA query corrigida.
        `available_tables` é uma lista opcional de nomes reais (ex.: vindas de
        INFORMATION_SCHEMA) pra ajudar quando o erro for "objeto inválido".
        """

    @abstractmethod
    def describe_tables(
        self,
        user_prompt: str,
        tables: list[dict],
    ) -> TableBriefsResult:
        """
        Fase de discovery: dado o prompt e as tabelas detectadas (com colunas
        reais + sample rows), pede à LLM um resumo curto + 2-4 análises sugeridas
        por tabela, sempre contextualizadas pelo pedido do usuário.

        `tables` é uma lista de dicts com: `name`, `description`, `use_case`,
        `columns_hint`, `real_columns`, `sample_rows` (0-3 linhas).
        """

    @abstractmethod
    def health_check(self) -> dict:
        """Retorna {'ok': bool, 'message': str, 'model': str}. Não levanta."""
