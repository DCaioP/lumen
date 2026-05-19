// Helpers que mapeiam DashboardSummary (real, vindo da API) para o shape
// que o design Prisma espera. Inferência de schema é heurística por keyword
// no project_name + description.

import type { DashboardSummary } from "../api";

export type SchemaId =
  | "vendas"
  | "estoque"
  | "financeiro"
  | "compras"
  | "rh"
  | "geral";

const SCHEMA_KEYWORDS: { id: SchemaId; words: string[] }[] = [
  { id: "vendas",     words: ["venda", "venda", "vendas", "faturamento", "receita", "ticket", "canal", "comercial"] },
  { id: "compras",    words: ["compra", "compras", "fornecedor", "fornecedores", "cotacao", "cotação", "pedido de compra"] },
  { id: "estoque",    words: ["estoque", "saldo", "armazem", "armazém", "sku", "produto", "produtos", "cobertura", "ponto de pedido"] },
  { id: "financeiro", words: ["financeiro", "receber", "pagar", "titulo", "título", "titulos", "inadimplencia", "inadimplência", "caixa", "fluxo", "aging", "vencido", "vencidas"] },
  { id: "rh",         words: ["rh", "folha", "absenteismo", "absenteísmo", "horas extras", "funcionario", "funcionário", "colaborador", "ferias", "férias"] },
];

export function inferSchema(name: string, description: string): SchemaId {
  const hay = `${name} ${description}`.toLowerCase();
  for (const { id, words } of SCHEMA_KEYWORDS) {
    if (words.some((w) => hay.includes(w))) return id;
  }
  return "geral";
}

export function humanize(slug: string): string {
  // "dashboard-vendas-mensais-2026" -> "Vendas mensais 2026"
  // Tira prefixos comuns e capitaliza primeira letra do resultado.
  const cleaned = slug
    .replace(/^(dashboard|relatorio|relatório|painel)[-_]?/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  if (!cleaned) return slug;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

const RTF = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto", style: "short" });

export function relativeAgo(iso: string): string {
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "";
  const diffMs = date.getTime() - Date.now();
  const diffSec = diffMs / 1000;
  const abs = Math.abs(diffSec);
  if (abs < 60)     return RTF.format(Math.round(diffSec), "second");
  if (abs < 3600)   return RTF.format(Math.round(diffSec / 60), "minute");
  if (abs < 86_400) return RTF.format(Math.round(diffSec / 3600), "hour");
  if (abs < 30 * 86_400) return RTF.format(Math.round(diffSec / 86_400), "day");
  if (abs < 12 * 30 * 86_400) return RTF.format(Math.round(diffSec / (30 * 86_400)), "month");
  return RTF.format(Math.round(diffSec / (365 * 86_400)), "year");
}

export function formatTokens(input: number, output: number): string {
  const total = (input || 0) + (output || 0);
  if (total >= 1000) return `${(total / 1000).toFixed(1)}k`;
  return String(total);
}

export function providerLabel(provider: string, model: string): string {
  const p = provider === "anthropic" ? "Anthropic"
          : provider === "openai" ? "OpenAI"
          : provider;
  return `${p} · ${model}`;
}

// Shape consumido pelos componentes de design (DashCard, DetailHeader).
export interface DashView {
  slug: string;
  human: string;
  schema: SchemaId;
  score: number;
  desc: string;
  provider: string;     // "Anthropic · Sonnet 4.5"
  tokens: string;       // "8.4k"
  created: string;
  ago: string;          // "há 12 min"
}

export function toDashView(d: DashboardSummary): DashView {
  return {
    slug: d.project_name,
    human: humanize(d.project_name),
    schema: inferSchema(d.project_name, d.description),
    score: d.score,
    desc: d.description,
    provider: providerLabel(d.provider, d.model),
    tokens: formatTokens(d.tokens_in, d.tokens_out),
    created: d.created_at,
    ago: relativeAgo(d.created_at),
  };
}
