"""
Schema-awareness para o gerador de dashboards.

Antes de chamar o LLM, montamos um conjunto de "hints" (linhas curtas
descrevendo tabelas reais do Protheus/Metrics relevantes ao prompt do usuário)
e injetamos no system prompt. Isso evita que o LLM invente nomes de tabela
(o exemplo histórico era chutar `SC7010` independente do contexto).

Estratégia atual (versão estável):
  1) Heurística por palavra-chave em pt-BR mapeando para tabelas Protheus
     bem conhecidas (catálogo curado abaixo).
  2) Refinamento opcional consultando o banco via `services.database` para
     descobrir colunas reais — usado quando a flag `refine_with_db=True` for
     passada e o banco estiver acessível.

A próxima evolução é trocar o catálogo curado por chamadas às tools MCP
(`mcp__kromos__mssql_search_columns`, `mcp__kromos__find_protheus_schema`).
Hoje as tools MCP só estão disponíveis dentro do Claude Code agent, não em
runtime de servidor — por isso o catálogo serve como fallback determinístico.
"""

from __future__ import annotations

import re
from typing import Iterable


# Catálogo curado: assunto -> (tabela, descrição, colunas-chave, use_case).
# `use_case` é a explicação em linguagem simples que aparece pro usuário final
# na UI de validação. Mantenha curto (1 frase) e didático.
_CATALOG: dict[str, list[tuple[str, str, list[str], str]]] = {
    "vendas": [
        ("SF2010", "Notas Fiscais de Saída",
         ["F2_FILIAL", "F2_DOC", "F2_EMISSAO", "F2_VALBRUT", "F2_CLIENTE"],
         "Faturamento e receita por período, cliente ou filial — fonte de 'quanto vendi'."),
        ("SD2010", "Itens das NFs de Saída",
         ["D2_FILIAL", "D2_DOC", "D2_COD", "D2_QUANT", "D2_TOTAL"],
         "Detalhe por produto vendido — quantidades e valores por SKU."),
    ],
    "pedidos": [
        ("SC5010", "Pedidos de Venda (cabeçalho)",
         ["C5_FILIAL", "C5_NUM", "C5_EMISSAO", "C5_CLIENTE", "C5_VEND1"],
         "Pedidos antes de virar nota — funil comercial e vendedor responsável."),
        ("SC6010", "Itens de Pedidos de Venda",
         ["C6_FILIAL", "C6_NUM", "C6_PRODUTO", "C6_QTDVEN", "C6_VALOR"],
         "Detalhe linha-a-linha de cada pedido (produto, quantidade pedida, valor)."),
    ],
    "compras": [
        ("SC7010", "Pedidos de Compra",
         ["C7_FILIAL", "C7_NUM", "C7_FORNECE", "C7_EMISSAO", "C7_TOTAL"],
         "O que foi comprado de cada fornecedor — volume e valor por OC."),
        ("SD1010", "Itens de NF de Entrada",
         ["D1_FILIAL", "D1_DOC", "D1_COD", "D1_QUANT", "D1_TOTAL"],
         "Produtos efetivamente recebidos (NF de entrada) — base pra giro de estoque."),
    ],
    "notas": [
        ("SF1010", "NFs de Entrada (cabeçalho)",
         ["F1_FILIAL", "F1_DOC", "F1_EMISSAO", "F1_FORNECE", "F1_VALBRUT"],
         "Notas fiscais recebidas de fornecedores — quanto foi gasto."),
        ("SF2010", "NFs de Saída (cabeçalho)",
         ["F2_FILIAL", "F2_DOC", "F2_EMISSAO", "F2_CLIENTE", "F2_VALBRUT"],
         "Notas fiscais emitidas a clientes — quanto foi vendido."),
    ],
    "estoque": [
        ("SB1010", "Cadastro de Produtos",
         ["B1_FILIAL", "B1_COD", "B1_DESC", "B1_UM", "B1_GRUPO"],
         "Mestre de produtos — descrição, unidade de medida, grupo/categoria."),
        ("SB2010", "Saldos em Estoque por Filial/Armazém",
         ["B2_FILIAL", "B2_COD", "B2_LOCAL", "B2_QATU", "B2_VATU1"],
         "Saldo atual de cada SKU em cada armazém — pra cobertura, ruptura, valoração."),
    ],
    "clientes": [
        ("SA1010", "Cadastro de Clientes",
         ["A1_FILIAL", "A1_COD", "A1_NOME", "A1_EST", "A1_VEND"],
         "Cadastro de clientes — nome, estado, vendedor responsável."),
    ],
    "fornecedores": [
        ("SA2010", "Cadastro de Fornecedores",
         ["A2_FILIAL", "A2_COD", "A2_NOME", "A2_EST"],
         "Cadastro de fornecedores — nome, estado, dados de contato."),
    ],
    "financeiro": [
        ("SE1010", "Títulos a Receber (em aberto: E1_BAIXA = ' ')",
         ["E1_FILIAL", "E1_NUM", "E1_CLIENTE", "E1_EMISSAO", "E1_VENCTO",
          "E1_VALOR", "E1_BAIXA", "E1_VALLIQ", "E1_HIST", "E1_PARCELA"],
         "Contas a receber — quem deve, quanto e quando vence."),
        ("SE2010", "Títulos a Pagar (em aberto: E2_BAIXA = ' ')",
         ["E2_FILIAL", "E2_NUM", "E2_FORNECE", "E2_EMISSAO", "E2_VENCTO",
          "E2_VALOR", "E2_BAIXA", "E2_VALLIQ", "E2_HIST", "E2_PARCELA"],
         "Contas a pagar — pra quem devemos, quanto e quando vence."),
    ],
    "funcionarios": [
        ("SRA010", "Cadastro de Funcionários",
         ["RA_FILIAL", "RA_MAT", "RA_NOME", "RA_CC", "RA_DEPTO"],
         "Cadastro de funcionários — matrícula, centro de custo, departamento."),
    ],
}


# Sinônimos -> chave canônica do catálogo.
_SYNONYMS: dict[str, str] = {
    "venda": "vendas",
    "vendas": "vendas",
    "faturamento": "vendas",
    "receita": "vendas",
    "nf": "notas",
    "nota": "notas",
    "notas": "notas",
    "fiscal": "notas",
    "pedido": "pedidos",
    "pedidos": "pedidos",
    "ordem": "pedidos",
    "compra": "compras",
    "compras": "compras",
    "fornecedor": "fornecedores",
    "fornecedores": "fornecedores",
    "estoque": "estoque",
    "produto": "estoque",
    "produtos": "estoque",
    "saldo": "estoque",
    "cliente": "clientes",
    "clientes": "clientes",
    "financeiro": "financeiro",
    "contas": "financeiro",
    "receber": "financeiro",
    "pagar": "financeiro",
    "tit": "financeiro",
    "funcionario": "funcionarios",
    "funcionarios": "funcionarios",
    "rh": "funcionarios",
    "folha": "funcionarios",
}


_TOKEN_RE = re.compile(r"[a-zA-Záàâãéêíóôõúç]+", re.IGNORECASE)


def _tokenize(prompt: str) -> Iterable[str]:
    for match in _TOKEN_RE.finditer(prompt.lower()):
        yield match.group(0)


def extract_hints(user_prompt: str, max_hints: int = 6) -> list[str]:
    """
    Retorna até `max_hints` linhas no formato:
        "SF2010 (Notas Fiscais de Saída) — colunas: F2_FILIAL, F2_DOC, F2_EMISSAO, F2_VALBRUT, F2_CLIENTE"
    Devolve lista vazia se nenhum tema do catálogo casou.
    """
    tokens = list(_tokenize(user_prompt))
    keys = [_SYNONYMS[t] for t in tokens if t in _SYNONYMS]

    # Desambiguação: "pedido(s) + compra(s)" → trata como "compras" e não "pedidos"
    # (no Protheus pedido de venda = SC5/SC6 e pedido de compra = SC7).
    if "pedidos" in keys and "compras" in keys:
        keys = [k for k in keys if k != "pedidos"]

    matched: list[str] = []
    seen_tables: set[str] = set()
    seen_keys: set[str] = set()

    for key in keys:
        if key in seen_keys:
            continue
        seen_keys.add(key)
        for entry in _CATALOG[key]:
            # entry: (table, desc, cols, use_case)  — use_case opcional
            table, desc, cols = entry[0], entry[1], entry[2]
            use_case = entry[3] if len(entry) > 3 else ""
            if table in seen_tables:
                continue
            seen_tables.add(table)
            line = f"{table} ({desc}) — colunas: {', '.join(cols)}"
            if use_case:
                line += f" — uso: {use_case}"
            matched.append(line)
            if len(matched) >= max_hints:
                return matched
    return matched


def refine_with_db(hints: list[str], env: str = "PROD") -> list[str]:
    """
    Opcional: para cada tabela mencionada nos hints, busca colunas reais no
    Oracle via DBA_TAB_COLUMNS. Falha silenciosamente se o banco estiver
    indisponível — schema_hints é best-effort, nunca trava a geração.
    """
    try:
        from services.database import consultar_protheus
    except Exception:
        return hints

    refined: list[str] = []
    for hint in hints:
        match = re.match(r"^([A-Z0-9]+)\s+\(([^)]+)\)", hint)
        if not match:
            refined.append(hint)
            continue
        table, desc = match.group(1), match.group(2)
        try:
            df = consultar_protheus(
                f"SELECT COLUMN_NAME FROM USER_TAB_COLUMNS "
                f"WHERE TABLE_NAME = '{table}' AND ROWNUM <= 20",
                env=env,
            )
            if df is None or df.empty:
                refined.append(hint)
                continue
            cols = ", ".join(df["COLUMN_NAME"].astype(str).tolist())
            refined.append(f"{table} ({desc}) — colunas reais: {cols}")
        except Exception:
            refined.append(hint)
    return refined
