// Cliente fetch tipado para a API Lumen. Os tipos espelham os Pydantic models
// em app/main.py (GenerateRequest, GenerateResponse, DashboardSummary).

export type Provider = "anthropic" | "openai";

export interface GenerateRequest {
  prompt: string;
  provider?: Provider;
  model?: string;
  fix_issues?: QAFinding[];
}

export interface QAFinding {
  file: string;
  severity: "error" | "warning";
  code: string;
  message: string;
}

export interface GenerateResponse {
  project_name: string;
  description: string;
  score: number;
  passed: boolean;
  issues: QAFinding[];
  warnings: QAFinding[];
  files_count: number;
  preview_url: string;
  detail_url: string;
}

export interface DashboardSummary {
  project_name: string;
  description: string;
  score: number;
  provider: string;
  model: string;
  created_at: string;
  tokens_in: number;
  tokens_out: number;
}

export interface HealthResponse {
  db: Record<string, { connected: boolean; message: string }>;
  llm: { provider: string; ok: boolean; message: string; model?: string };
  output_dir: string;
}

export interface QualityReport {
  project_name: string;
  score: number;
  passed: boolean;
  issues: QAFinding[];
  warnings: QAFinding[];
  checks_run: string[];
  llm?: {
    provider: string;
    model: string;
    tokens_in: number;
    tokens_out: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
  };
  agent_md_hash?: string;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  if (!response.ok) {
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // não-JSON, mantemos como texto
    }
    throw new ApiError(response.status, parsed);
  }
  return (await response.json()) as T;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export const api = {
  generate: (body: GenerateRequest) =>
    jsonFetch<GenerateResponse>("/api/dashboards", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  list: () => jsonFetch<DashboardSummary[]>("/api/dashboards"),
  detail: (name: string) =>
    jsonFetch<QualityReport>(`/api/dashboards/${encodeURIComponent(name)}`),
  rerunQa: (name: string) =>
    jsonFetch<QualityReport>(
      `/api/dashboards/${encodeURIComponent(name)}/qa`,
      { method: "POST" },
    ),
  health: () => jsonFetch<HealthResponse>("/api/health"),
};

export interface StreamEvent {
  state: string;
  payload: Record<string, unknown>;
}

/**
 * Consome o SSE de POST /api/dashboards/stream. Chama `onEvent` para cada evento;
 * resolve com o GenerateResponse no `done`, rejeita em `error`.
 */
export async function generateStream(
  body: GenerateRequest,
  onEvent: (ev: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<GenerateResponse> {
  const response = await fetch("/api/dashboards/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    throw new ApiError(response.status, text || "stream falhou");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let finalPayload: GenerateResponse | null = null;
  let errorPayload: Record<string, unknown> | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // Eventos SSE chegam separados por linha em branco
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const parsed = parseSseBlock(block);
      if (!parsed) continue;
      onEvent(parsed);
      if (parsed.state === "done") finalPayload = parsed.payload as unknown as GenerateResponse;
      if (parsed.state === "error") errorPayload = parsed.payload;
    }
  }

  if (errorPayload) {
    throw new ApiError(
      typeof errorPayload.status === "number" ? errorPayload.status : 500,
      errorPayload,
    );
  }
  if (!finalPayload) {
    throw new ApiError(500, "stream encerrou sem evento `done`");
  }
  return finalPayload;
}

function parseSseBlock(block: string): StreamEvent | null {
  let state = "";
  let dataRaw = "";
  for (const line of block.split("\n")) {
    if (line.startsWith("event: ")) state = line.slice(7).trim();
    else if (line.startsWith("data: ")) dataRaw += line.slice(6);
  }
  if (!state) return null;
  try {
    const payload = dataRaw ? JSON.parse(dataRaw) : {};
    return { state, payload };
  } catch {
    return { state, payload: { raw: dataRaw } };
  }
}

export function previewUrl(name: string): string {
  // Trailing slash é importante: faz o browser resolver `<script src="x.js">`
  // como `/api/dashboards/<name>/preview/x.js` (que o backend serve).
  return `/api/dashboards/${encodeURIComponent(name)}/preview/`;
}
