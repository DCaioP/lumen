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
from .spec import (
    AnalysisBrief,
    DashboardSpec,
    GenerationResult,
    LLMUsage,
    QueryPlan,
    QueryPlanResult,
    TableBrief,
    TableBriefsResult,
)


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


_PLAN_TOOL_NAME = "submit_query_plan"
_PLAN_TOOL_SCHEMA = {
    "name": _PLAN_TOOL_NAME,
    "description": (
        "Propõe as SELECTs SQL que o dashboard usaria, SEM gerar HTML/JS. "
        "Cada query será executada com row limit para validação antes da "
        "geração final. Proponha entre 1 e 6 queries cobrindo os principais "
        "indicadores pedidos pelo usuário."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "queries": {
                "type": "array",
                "minItems": 1,
                "maxItems": 6,
                "items": {
                    "type": "object",
                    "properties": {
                        "source": {
                            "type": "string",
                            "enum": ["protheus", "metrics"],
                            "description": "'protheus' (Oracle) ou 'metrics' (SQL Server)",
                        },
                        "purpose": {
                            "type": "string",
                            "description": "Para que serve essa query, em pt-BR curto",
                        },
                        "sql": {
                            "type": "string",
                            "description": (
                                "SELECT completo, single statement, sem ; final. "
                                "Oracle: use FETCH FIRST n ROWS ONLY ou ROWNUM. "
                                "SQL Server: use TOP n ou OFFSET 0 ROWS FETCH NEXT n ROWS ONLY "
                                "— NUNCA `FETCH FIRST` solto (não suportado)."
                            ),
                        },
                    },
                    "required": ["source", "purpose", "sql"],
                },
            },
        },
        "required": ["queries"],
    },
}

_BRIEF_TOOL_NAME = "submit_table_briefs"
_BRIEF_TOOL_SCHEMA = {
    "name": _BRIEF_TOOL_NAME,
    "description": (
        "Para cada tabela detectada no pedido do usuário, devolve um resumo "
        "curto (1-2 frases) sobre o que a tabela armazena e 2-4 análises "
        "concretas e úteis que poderiam ser feitas com ela — sempre "
        "considerando o pedido original. Use linguagem direta em pt-BR."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "briefs": {
                "type": "array",
                "minItems": 1,
                "items": {
                    "type": "object",
                    "properties": {
                        "table": {"type": "string", "description": "Nome da tabela (igual ao recebido)."},
                        "summary": {
                            "type": "string",
                            "description": "1-2 frases sobre o conteúdo da tabela.",
                        },
                        "analyses": {
                            "type": "array",
                            "minItems": 2,
                            "maxItems": 4,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "id": {
                                        "type": "string",
                                        "description": "kebab-case curto (ex.: 'ranking-vendedores').",
                                    },
                                    "title": {
                                        "type": "string",
                                        "description": "Até 6 palavras, formato de chip.",
                                    },
                                    "hint": {
                                        "type": "string",
                                        "description": "1 frase descritiva do que essa análise mostraria.",
                                    },
                                },
                                "required": ["id", "title", "hint"],
                            },
                        },
                    },
                    "required": ["table", "summary", "analyses"],
                },
            },
        },
        "required": ["briefs"],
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
        validated_queries: list[dict] | None = None,
    ) -> GenerationResult:
        system_blocks = self._build_system_blocks(system_prompt, schema_hints, validated_queries)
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

    def propose_queries(
        self,
        user_prompt: str,
        schema_hints: list[str] | None = None,
        max_queries: int = 4,
    ) -> QueryPlanResult:
        max_queries = max(1, min(int(max_queries), 6))
        system_text = _build_plan_system_prompt(schema_hints)
        user_content = (
            f"Pedido do usuário:\n\n{user_prompt.strip()}\n\n"
            f"Proponha EXATAMENTE {max_queries} SELECT(s) via tool "
            "`submit_query_plan`. Pense em quais indicadores o usuário pediu "
            "e cubra os principais — priorize qualidade sobre quantidade. "
            "NÃO gere HTML/JS — só SQL."
        )

        # max_tokens curto: só JSON com SQL, não há HTML/CSS gigante aqui.
        resp = self._client.messages.create(
            model=self.model,
            max_tokens=4000,
            system=system_text,
            messages=[{"role": "user", "content": user_content}],
            tools=[_PLAN_TOOL_SCHEMA],
            tool_choice={"type": "tool", "name": _PLAN_TOOL_NAME},
        )
        _raise_if_truncated(resp)

        plan_input = _extract_plan_input(resp)
        try:
            queries = [QueryPlan(**q) for q in plan_input.get("queries", [])]
        except Exception as exc:
            raise LLMError(f"QueryPlan inválido vindo do LLM: {exc}")
        if not queries:
            raise LLMError("LLM não devolveu nenhuma query")

        usage = LLMUsage(
            provider=self.name,
            model=self.model,
            tokens_in=getattr(resp.usage, "input_tokens", 0) or 0,
            tokens_out=getattr(resp.usage, "output_tokens", 0) or 0,
            cache_read_tokens=getattr(resp.usage, "cache_read_input_tokens", 0) or 0,
            cache_write_tokens=getattr(resp.usage, "cache_creation_input_tokens", 0) or 0,
        )
        # Cap defensivo: se o LLM ignorar o "EXATAMENTE N", capamos no backend.
        return QueryPlanResult(queries=queries[:max_queries], usage=usage)

    def fix_query(
        self,
        user_prompt: str,
        source: str,
        failed_sql: str,
        error: str,
        schema_hints: list[str] | None = None,
        available_tables: list[str] | None = None,
    ) -> QueryPlanResult:
        system_text = _build_fix_system_prompt(source, schema_hints, available_tables)
        user_content = (
            f"Pedido original do usuário:\n{user_prompt.strip()}\n\n"
            f"## SQL que falhou ({source}):\n```sql\n{failed_sql.strip()}\n```\n\n"
            f"## Erro retornado pelo banco:\n```\n{error.strip()}\n```\n\n"
            "Corrija a query. Use a tool `submit_query_plan` com EXATAMENTE 1 "
            "query corrigida. Mantenha `source` igual ao original."
        )

        resp = self._client.messages.create(
            model=self.model,
            max_tokens=4000,
            system=system_text,
            messages=[{"role": "user", "content": user_content}],
            tools=[_PLAN_TOOL_SCHEMA],
            tool_choice={"type": "tool", "name": _PLAN_TOOL_NAME},
        )
        _raise_if_truncated(resp)
        plan_input = _extract_plan_input(resp)
        try:
            queries = [QueryPlan(**q) for q in plan_input.get("queries", [])]
        except Exception as exc:
            raise LLMError(f"QueryPlan inválido vindo do LLM no fix: {exc}")
        if not queries:
            raise LLMError("LLM não devolveu nenhuma query corrigida")

        usage = LLMUsage(
            provider=self.name,
            model=self.model,
            tokens_in=getattr(resp.usage, "input_tokens", 0) or 0,
            tokens_out=getattr(resp.usage, "output_tokens", 0) or 0,
            cache_read_tokens=getattr(resp.usage, "cache_read_input_tokens", 0) or 0,
            cache_write_tokens=getattr(resp.usage, "cache_creation_input_tokens", 0) or 0,
        )
        # Pega só a primeira query (forçamos 1 na descrição do prompt).
        return QueryPlanResult(queries=queries[:1], usage=usage)

    def describe_tables(
        self,
        user_prompt: str,
        tables: list[dict],
    ) -> TableBriefsResult:
        if not tables:
            return TableBriefsResult(
                briefs=[],
                usage=LLMUsage(provider=self.name, model=self.model),
            )

        system_text = (
            "Você é um analista de dados conversando com o usuário sobre o catálogo "
            "do ERP Protheus. Para cada tabela detectada no pedido, devolva via "
            "tool `submit_table_briefs`:\n"
            "  - `summary`: 1-2 frases claras, em pt-BR, explicando o que a tabela "
            "armazena (use as colunas reais e as linhas de amostra como pista).\n"
            "  - `analyses`: 2-4 ângulos de análise CONCRETOS, sempre considerando "
            "o pedido original do usuário. Cada um tem `id` (kebab-case), `title` "
            "(até 6 palavras) e `hint` (1 frase do que essa análise mostraria).\n\n"
            "Evite genéricos como 'fazer um dashboard'. Prefira: 'Ranking de "
            "vendedores no mês', 'Ticket médio por região', 'Comparativo YoY de "
            "receita por canal'. Use o nome real das colunas quando ajudar."
        )

        lines = [f"Pedido do usuário:\n\n{user_prompt.strip()}\n", "## Tabelas detectadas:"]
        for t in tables:
            real_cols = t.get("real_columns") or []
            sample_rows = t.get("sample_rows") or []
            lines.append(
                f"\n### `{t['name']}` — {t.get('description', '').strip()}"
            )
            if t.get("use_case"):
                lines.append(f"- Uso típico: {t['use_case']}")
            if real_cols:
                shown = ", ".join(real_cols[:25])
                more = f" (+{len(real_cols) - 25})" if len(real_cols) > 25 else ""
                lines.append(f"- Colunas reais: {shown}{more}")
            elif t.get("columns_hint"):
                lines.append(f"- Colunas conhecidas (catálogo): {', '.join(t['columns_hint'])}")
            if sample_rows:
                lines.append("- Amostra (1-3 linhas reais):")
                for row in sample_rows[:3]:
                    snippet = ", ".join(f"{k}={_short(v)}" for k, v in list(row.items())[:6])
                    lines.append(f"  · {snippet}")
        lines.append(
            "\nDevolva briefs para TODAS as tabelas acima, na mesma ordem. "
            "Use a tool `submit_table_briefs`."
        )
        user_content = "\n".join(lines)

        resp = self._client.messages.create(
            model=self.model,
            max_tokens=3500,
            system=system_text,
            messages=[{"role": "user", "content": user_content}],
            tools=[_BRIEF_TOOL_SCHEMA],
            tool_choice={"type": "tool", "name": _BRIEF_TOOL_NAME},
        )
        _raise_if_truncated(resp)
        brief_input = _extract_named_tool_input(resp, _BRIEF_TOOL_NAME)
        try:
            briefs = [
                TableBrief(
                    table=str(b.get("table", "")).strip(),
                    summary=str(b.get("summary", "")).strip(),
                    analyses=[AnalysisBrief(**a) for a in (b.get("analyses") or [])],
                )
                for b in brief_input.get("briefs", [])
            ]
        except Exception as exc:
            raise LLMError(f"TableBriefs inválidos vindos do LLM: {exc}")

        usage = LLMUsage(
            provider=self.name,
            model=self.model,
            tokens_in=getattr(resp.usage, "input_tokens", 0) or 0,
            tokens_out=getattr(resp.usage, "output_tokens", 0) or 0,
            cache_read_tokens=getattr(resp.usage, "cache_read_input_tokens", 0) or 0,
            cache_write_tokens=getattr(resp.usage, "cache_creation_input_tokens", 0) or 0,
        )
        return TableBriefsResult(briefs=briefs, usage=usage)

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
        self,
        system_prompt: str,
        schema_hints: list[str] | None,
        validated_queries: list[dict] | None = None,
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
        if validated_queries:
            blocks.append({
                "type": "text",
                "text": _format_validated_queries_block(validated_queries),
            })
        blocks.append({
            "type": "text",
            "text": (
                "Para entregar o resultado, chame a tool `submit_dashboard`. "
                "Não responda em texto puro."
            ),
        })
        return blocks


# ---- module-level helpers ---------------------------------------------

def _build_plan_system_prompt(schema_hints: list[str] | None) -> str:
    """System prompt curto, focado APENAS em propor SELECTs."""
    parts = [
        "Você é um planejador de SQL para o sistema Lumen. Sua única tarefa "
        "agora é propor as SELECTs que o dashboard pedido usaria — NÃO gere "
        "HTML/CSS/JS.",
        "",
        "## Fontes disponíveis",
        "- `protheus` → Oracle ERP (tabelas SA1010, SF2010, SE1010, etc).",
        "  - Sintaxe: `FETCH FIRST n ROWS ONLY`, `ROWNUM <= n`, `SYSDATE`, "
        "`TO_DATE(col, 'YYYYMMDD')`, `ADD_MONTHS`, `TO_CHAR`.",
        "  - Soft delete: SEMPRE filtre `AND D_E_L_E_T_ = ' '`.",
        "  - Datas no Protheus são VARCHAR2(8) formato 'YYYYMMDD'.",
        "- `metrics` → SQL Server (Microsoft).",
        "  - **NÃO use `FETCH FIRST n ROWS ONLY` sozinho** — quebra no SQL Server.",
        "  - Limite via `SELECT TOP n ...` OU "
        "`... ORDER BY col OFFSET 0 ROWS FETCH NEXT n ROWS ONLY`.",
        "  - Sintaxe de data: `GETDATE()`, `DATEADD(month, -1, GETDATE())`, "
        "`FORMAT(col, 'yyyy-MM')`.",
        "",
        "## Regras de output",
        "- Cada query: single statement, sem `;` no fim, só SELECT/WITH.",
        "- Preferir agregações já no SQL (GROUP BY, SUM, AVG) ao invés de "
        "trazer linha-a-linha pra agregar no frontend.",
        "- Marque `source` corretamente — Protheus vs Metrics.",
    ]
    if schema_hints:
        parts.extend([
            "",
            "## Schema-hints (tabelas Protheus candidatas)",
            *(f"- {h}" for h in schema_hints),
        ])
    return "\n".join(parts)


def _build_fix_system_prompt(
    source: str,
    schema_hints: list[str] | None,
    available_tables: list[str] | None,
) -> str:
    """System prompt para corrigir uma SELECT que falhou."""
    parts = [
        "Você é um corretor de SQL para o sistema Lumen. Recebeu uma SELECT que "
        "FALHOU ao executar e o erro retornado pelo banco. Sua tarefa: "
        "devolver UMA query corrigida (não múltiplas).",
        "",
        "## Análise do erro",
        "- Erro tipo 'Nome de objeto inválido' / 'table does not exist' → "
        "o nome da tabela está errado. Use UMA das tabelas reais listadas abaixo "
        "(se houver) — NÃO invente. Se nenhuma encaixa, use `INFORMATION_SCHEMA.TABLES` "
        "(SQL Server) ou `USER_TABLES` (Oracle) numa query alternativa que "
        "ajude o usuário a descobrir o esquema.",
        "- Erro de sintaxe → revise dialeto. Ver seção abaixo.",
        "- Erro de coluna inválida → o nome da coluna está errado. Use só as "
        "colunas listadas nos schema-hints OU faça `SELECT * FROM tabela WHERE "
        "1=0` se precisa descobrir colunas.",
        "",
    ]
    if source == "protheus":
        parts.extend([
            "## Sintaxe Oracle (source='protheus')",
            "- Limit: `FETCH FIRST n ROWS ONLY` OU `WHERE ROWNUM <= n`.",
            "- Datas: `TO_DATE(col, 'YYYYMMDD')`, `SYSDATE`, `ADD_MONTHS`.",
            "- Soft delete: SEMPRE filtre `AND D_E_L_E_T_ = ' '`.",
        ])
    else:
        parts.extend([
            "## Sintaxe SQL Server (source='metrics')",
            "- Limit: `SELECT TOP n ...` OU `... ORDER BY col OFFSET 0 ROWS "
            "FETCH NEXT n ROWS ONLY`. NUNCA `FETCH FIRST n ROWS ONLY` sozinho.",
            "- Datas: `GETDATE()`, `DATEADD(month, -1, GETDATE())`, "
            "`FORMAT(col, 'yyyy-MM')`.",
        ])
    if schema_hints:
        parts.extend([
            "",
            "## Schema-hints (catálogo Protheus)",
            *(f"- {h}" for h in schema_hints),
        ])
    if available_tables:
        parts.extend([
            "",
            f"## Tabelas reais disponíveis em '{source}' (use SÓ estas)",
            *(f"- {t}" for t in available_tables[:80]),
        ])
        if len(available_tables) > 80:
            parts.append(f"...mais {len(available_tables) - 80} tabelas omitidas.")
    parts.extend([
        "",
        "## Saída",
        "Chame `submit_query_plan` com `queries` contendo UMA única entrada "
        "(source, purpose, sql). Mantenha source igual ao original.",
    ])
    return "\n".join(parts)


def _format_validated_queries_block(validated: list[dict]) -> str:
    """
    Renderiza as queries já testadas para colar no system prompt da geração.
    Cada item: {source, purpose, sql, columns, sample_row_count}.
    """
    lines = [
        "",
        "## SQL já validado (REUTILIZE estas queries — não invente novas)",
        "Estas SELECTs foram executadas com sucesso contra o banco real:",
        "",
    ]
    for i, q in enumerate(validated, 1):
        lines.append(f"### Query {i} ({q.get('source', '?')}) — {q.get('purpose', '?')}")
        lines.append("```sql")
        lines.append(q.get("sql", "").strip())
        lines.append("```")
        cols = q.get("columns") or []
        if cols:
            lines.append(f"Colunas retornadas: {', '.join(cols)}")
        if q.get("sample_row_count") is not None:
            lines.append(f"Retornou {q['sample_row_count']} linha(s) na amostra.")
        lines.append("")
    return "\n".join(lines)


def _extract_plan_input(response) -> dict:
    """Pega o input do bloco tool_use do plan tool."""
    return _extract_named_tool_input(response, _PLAN_TOOL_NAME)


def _extract_named_tool_input(response, tool_name: str) -> dict:
    """Pega o input do bloco tool_use cujo nome bate. Falha clara se não houver."""
    for block in response.content:
        if getattr(block, "type", None) == "tool_use" and block.name == tool_name:
            inp = block.input
            if not isinstance(inp, dict):
                raise LLMError(f"{tool_name} tool_use.input não é dict: {type(inp).__name__}")
            return inp
    raise LLMError(f"LLM não chamou a tool {tool_name}")


def _short(v) -> str:
    """Trunca um valor para exibição numa amostra de linha."""
    s = "" if v is None else str(v)
    s = s.replace("\n", " ").strip()
    return s if len(s) <= 32 else s[:29] + "…"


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
