import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, generateStream, type GenerateRequest, type StreamEvent } from "../api";
import Icon from "../components/Icon";

const GEN_STAGES = [
  { id: "queued",  name: "Na fila",              icon: "queue",        dur: 1.2 },
  { id: "schema",  name: "Consultando schema",   icon: "database",     dur: 4.5 },
  { id: "ai",      name: "Gerando com IA",       icon: "sparkle",      dur: 18  },
  { id: "qa",      name: "Validando qualidade",  icon: "shield-check", dur: 6   },
  { id: "write",   name: "Gravando arquivos",    icon: "floppy-disk",  dur: 1.8 },
  { id: "done",    name: "Concluído",            icon: "check",        dur: 0   },
] as const;

// Mapeamento do estado vindo do SSE do backend -> índice da timeline visual.
const STATE_TO_STAGE: Record<string, number> = {
  queued: 0,
  querying_schema: 1,
  generating: 2,
  qa_running: 3,
  writing: 4,
  done: 5,
};

type LogLvl = "info" | "tool" | "sql" | "qa" | "ok" | "warn" | "error";

interface LogLine {
  key: string;
  ts: string;
  lvl: LogLvl;
  msg: string;
}

const EXAMPLES = [
  { variant: "vendas",     icon: "trend-up",          title: "Vendas mensais por canal",     desc: "Receita líquida, ticket médio e comparativo mês-a-mês." },
  { variant: "estoque",    icon: "package",           title: "Cobertura de estoque",         desc: "Dias de cobertura por SKU e itens abaixo do ponto de pedido." },
  { variant: "financeiro", icon: "currency-dollar",   title: "Fluxo de caixa projetado",     desc: "Entradas, saídas e saldo projetado para os próximos 90 dias." },
  { variant: "compras",    icon: "truck",             title: "Top fornecedores",             desc: "Volume comprado, lead time e nota de qualidade YTD." },
];

const PROVIDERS = [
  { name: "Padrão",    sub: "sistema escolhe",     icon: "sparkle"     },
  { name: "Anthropic", sub: "Claude Sonnet 4.5",   icon: "circle-half" },
  { name: "OpenAI",    sub: "GPT-4o",              icon: "circle"      },
] as const;

type Mode = "idle" | "gen" | "error";

export default function Home() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>("idle");
  const [prompt, setPrompt] = useState("");
  const [provider, setProvider] = useState<(typeof PROVIDERS)[number]["name"]>("Padrão");

  const [stageIdx, setStageIdx] = useState(0);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Tick para mostrar ETA decorrendo
  useEffect(() => {
    if (mode !== "gen" || startedAt == null) return;
    const id = setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 200);
    return () => clearInterval(id);
  }, [mode, startedAt]);

  const totalDur = useMemo(() => GEN_STAGES.reduce((a, s) => a + s.dur, 0), []);
  const remaining = Math.max(0, totalDur - elapsed);

  function pushLog(line: Omit<LogLine, "key" | "ts">) {
    const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    setLogs((L) => [...L, { ...line, ts, key: `${ts}-${L.length}` }]);
  }

  function handleEvent(ev: StreamEvent) {
    const idx = STATE_TO_STAGE[ev.state];
    if (idx != null) setStageIdx(idx);

    const p = ev.payload || {};
    switch (ev.state) {
      case "queued":
        pushLog({ lvl: "info", msg: `Recebi seu pedido (${p.prompt_length ?? "?"} chars). Reservando worker…` });
        break;
      case "querying_schema":
        pushLog({ lvl: "tool", msg: `provider · ${p.provider ?? "?"} (${p.model ?? "?"})` });
        pushLog({ lvl: "info", msg: "Procurando tabelas relevantes no Protheus…" });
        break;
      case "generating":
        pushLog({ lvl: "info", msg: `${p.schema_hints_count ?? 0} tabela(s) injetadas no contexto.` });
        pushLog({ lvl: "ai" as LogLvl, msg: "Modelo desenhando o dashboard. Pode demorar 30-90s…" });
        break;
      case "qa_running":
        pushLog({ lvl: "ok", msg: `Dashboard recebido (${p.files ?? "?"} arquivo(s)). Rodando QA…` });
        break;
      case "writing":
        pushLog({ lvl: "ok", msg: `Score final ${p.score ?? "?"}/100. Gravando…` });
        break;
      case "done":
        pushLog({ lvl: "ok", msg: "✨ Dashboard pronto. Abrindo preview…" });
        break;
      case "error":
        pushLog({ lvl: "error", msg: String(p.message ?? p.error_message ?? "erro desconhecido") });
        break;
    }
  }

  async function startGeneration() {
    if (!prompt.trim()) return;
    setMode("gen");
    setLogs([]);
    setStageIdx(0);
    setElapsed(0);
    setStartedAt(Date.now());
    setError(null);

    abortRef.current?.abort();
    abortRef.current = new AbortController();

    const body: GenerateRequest = {
      prompt: prompt.trim(),
      provider: provider === "Anthropic" ? "anthropic"
              : provider === "OpenAI" ? "openai"
              : undefined,
    };

    try {
      const result = await generateStream(body, handleEvent, abortRef.current.signal);
      // Pequena pausa pra UI mostrar o "done"
      setTimeout(() => {
        setMode("idle");
        setPrompt("");
        navigate(`/dashboards/${encodeURIComponent(result.project_name)}`);
      }, 800);
    } catch (err) {
      setError(err);
      setMode("error");
    }
  }

  function cancel() {
    abortRef.current?.abort();
    setMode("idle");
  }

  return (
    <main className="page" data-screen-label={`01 Home · ${mode}`}>
      {mode === "idle" && (
        <HomeIdle
          prompt={prompt}
          setPrompt={setPrompt}
          provider={provider}
          setProvider={setProvider}
          onStart={startGeneration}
        />
      )}
      {mode === "gen" && (
        <HomeGenerating
          prompt={prompt}
          provider={provider}
          stageIdx={stageIdx}
          elapsed={elapsed}
          remaining={remaining}
          logs={logs}
          onCancel={cancel}
        />
      )}
      {mode === "error" && (
        <HomeErrorView
          error={error}
          onRetry={startGeneration}
          onEdit={() => setMode("idle")}
        />
      )}
    </main>
  );
}

// ---------- IDLE ----------

interface IdleProps {
  prompt: string;
  setPrompt: (v: string) => void;
  provider: (typeof PROVIDERS)[number]["name"];
  setProvider: (v: (typeof PROVIDERS)[number]["name"]) => void;
  onStart: () => void;
}

function HomeIdle({ prompt, setPrompt, provider, setProvider, onStart }: IdleProps) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);

  const greeting = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return "Bom dia";
    if (h < 18) return "Boa tarde";
    return "Boa noite";
  }, []);

  function fillExample(text: string) {
    setPrompt(text);
    setTimeout(() => taRef.current?.focus(), 0);
  }

  return (
    <div className="fade-in">
      <div className="home-hero">
        <div className="home-greeting">
          <span className="dot" />
          {greeting}, Renata · Lumen pronto
        </div>
        <h1 className="page-title">
          O que você quer <em>visualizar</em> hoje?
        </h1>
        <p className="page-lead">
          Descreva o dashboard como se estivesse pedindo a um colega.
          Conecto no Protheus, escrevo o SQL, e te entrego um dashboard interativo em segundos.
        </p>
      </div>

      <div className={`prompt-card ${focused ? "focused" : ""}`}>
        <textarea
          ref={taRef}
          className="prompt-textarea"
          placeholder="Ex.: Dashboard de vendas mensais por canal, com ticket médio e comparativo do ano passado…"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          rows={4}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onStart();
            }
          }}
        />
        <div className="prompt-toolbar">
          <div className="prompt-toolbar-left">
            <ProviderPill
              provider={provider}
              setProvider={setProvider}
              open={open}
              setOpen={setOpen}
            />
            <button className="prompt-pill" title="Anexar contexto (em breve)">
              <Icon name="paperclip" /> Contexto
            </button>
            <button className="prompt-pill" title="Quem vai usar (em breve)">
              <Icon name="users" /> Público
            </button>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span className="prompt-char-count">
              {prompt.length > 0 ? `${prompt.length} car.` : "⌘ + ⏎ pra gerar"}
            </span>
            <button className="btn btn-primary" onClick={onStart} disabled={!prompt.trim()}>
              <Icon name="sparkle" weight="fill" />
              Gerar dashboard
            </button>
          </div>
        </div>
      </div>

      <div className="examples-strip">
        <h6>
          <Icon name="lightbulb" /> Ou comece por um exemplo
        </h6>
        <div className="examples-grid">
          {EXAMPLES.map((ex) => (
            <button
              key={ex.title}
              className="example-card"
              onClick={() => fillExample(`${ex.title} — ${ex.desc}`)}
            >
              <div className={`example-icon ${ex.variant}`}>
                <Icon name={ex.icon} weight="bold" />
              </div>
              <div className="example-body">
                <div className="example-title">{ex.title}</div>
                <div className="example-desc">{ex.desc}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

interface ProviderPillProps {
  provider: (typeof PROVIDERS)[number]["name"];
  setProvider: (v: (typeof PROVIDERS)[number]["name"]) => void;
  open: boolean;
  setOpen: (v: boolean) => void;
}

function ProviderPill({ provider, setProvider, open, setOpen }: ProviderPillProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function close(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open, setOpen]);

  return (
    <div style={{ position: "relative" }} ref={ref}>
      <button className="prompt-pill active" onClick={() => setOpen(!open)}>
        <Icon name="cpu" />
        {provider}
        <Icon name="caret-down" className="caret" />
      </button>
      {open && (
        <div
          className="card scale-in"
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            left: 0,
            zIndex: 40,
            minWidth: 220,
            padding: 6,
            boxShadow: "var(--shadow-lg)",
          }}
        >
          {PROVIDERS.map((o) => {
            const active = provider === o.name;
            return (
              <button
                key={o.name}
                onClick={() => {
                  setProvider(o.name);
                  setOpen(false);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  width: "100%",
                  padding: "8px 10px",
                  border: "none",
                  background: active
                    ? "color-mix(in oklab, var(--primary) 10%, transparent)"
                    : "transparent",
                  borderRadius: 7,
                  cursor: "pointer",
                  textAlign: "left",
                  color: "var(--text-main)",
                  font: "inherit",
                }}
              >
                <Icon
                  name={o.icon}
                  weight={active ? "fill" : "regular"}
                  style={{ color: active ? "var(--primary)" : "var(--text-sec)", fontSize: 16 }}
                />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{o.name}</div>
                  <div style={{ fontSize: 11, color: "var(--text-sec)", fontFamily: "var(--font-mono)" }}>
                    {o.sub}
                  </div>
                </div>
                {active && <Icon name="check" weight="bold" style={{ color: "var(--primary)" }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- GENERATING ----------

interface GenProps {
  prompt: string;
  provider: string;
  stageIdx: number;
  elapsed: number;
  remaining: number;
  logs: LogLine[];
  onCancel: () => void;
}

function HomeGenerating({ prompt, provider, stageIdx, elapsed, remaining, logs, onCancel }: GenProps) {
  return (
    <div className="fade-in" data-screen-label="01b Home · Gerando">
      <div className="home-hero" style={{ marginBottom: 24 }}>
        <div className="home-greeting">
          <span className="dot" />
          Gerando agora · não feche a aba
        </div>
        <h1 className="page-title" style={{ fontSize: 36 }}>
          Tô <em>desenhando</em> seu dashboard…
        </h1>
        <p className="page-lead" style={{ fontSize: 15 }}>
          <strong style={{ color: "var(--text-main)" }}>"{prompt}"</strong>
        </p>
      </div>

      <div className="gen-stage">
        <div className="gen-header">
          <div className="gen-header-orb" />
          <div className="gen-header-text">
            <div className="gen-header-title">Trabalho em andamento</div>
            <div className="gen-header-sub">
              Etapa <strong>{stageIdx + 1}/{GEN_STAGES.length}</strong>
              {" · "}provedor <strong>{provider === "Padrão" ? "Anthropic" : provider}</strong>
            </div>
          </div>
          <div className="gen-header-eta">
            <span className="gen-eta-label">Faltam</span>
            <span className="gen-eta-value">~{Math.ceil(remaining)}s</span>
            <span className="gen-eta-sub">{Math.floor(elapsed)}s decorridos</span>
          </div>
        </div>

        <div className="gen-timeline">
          {GEN_STAGES.map((s, i) => {
            const state = i < stageIdx ? "passed" : i === stageIdx ? "active" : "pending";
            return (
              <div key={s.id} className={`gen-stage-row ${state}`}>
                <div className="gen-stage-icon">
                  <Icon name={state === "passed" ? "check" : s.icon} weight={state === "passed" ? "bold" : "regular"} />
                </div>
                <div className="gen-stage-body">
                  <div className="gen-stage-name">{s.name}</div>
                  <div className="gen-stage-meta">
                    {state === "passed" && (
                      <>
                        <span className="dur">~{s.dur.toFixed(1)}s</span>
                        {" · "}
                        <Icon name="check-circle" weight="fill" style={{ color: "var(--success)" }} />
                      </>
                    )}
                    {state === "active" && <span className="dur">em andamento…</span>}
                    {state === "pending" && <span style={{ opacity: 0.6 }}>~{s.dur}s</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="gen-console">
          <div className="gen-console-header">
            <div className="dots">
              <span /><span /><span className="live" />
            </div>
            <div className="gen-console-label">
              <strong>$ lumen.run</strong> · live trace
            </div>
            <button className="gen-console-cancel" onClick={onCancel}>
              <Icon name="x" /> cancelar
            </button>
          </div>
          <div className="gen-console-body">
            <LogStream logs={logs} />
          </div>
        </div>
      </div>
    </div>
  );
}

function LogStream({ logs }: { logs: LogLine[] }) {
  const visible = logs.slice(-11);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {visible.length === 0 ? (
        <div className="gen-log-line">
          <span className="ts">--:--:--</span>
          <span className="lvl info">init</span>
          <span className="msg">Inicializando worker…</span>
        </div>
      ) : (
        visible.map((l) => (
          <div key={l.key} className="gen-log-line">
            <span className="ts">{l.ts}</span>
            <span className={`lvl ${l.lvl}`}>{l.lvl}</span>
            <span className="msg">{l.msg}</span>
          </div>
        ))
      )}
    </div>
  );
}

// ---------- ERROR ----------

interface ErrorProps {
  error: unknown;
  onRetry: () => void;
  onEdit: () => void;
}

function HomeErrorView({ error, onRetry, onEdit }: ErrorProps) {
  const { headline, body, hint } = extractErrorParts(error);
  return (
    <div className="fade-in">
      <div className="home-hero" style={{ marginBottom: 24 }}>
        <div className="home-greeting" style={{ color: "var(--danger)" }}>
          <Icon name="warning-octagon" weight="fill" /> Geração interrompida
        </div>
        <h1 className="page-title" style={{ fontSize: 36 }}>
          Hmm, deu <em>ruim</em> dessa vez.
        </h1>
        <p className="page-lead" style={{ fontSize: 15 }}>
          Mas a culpa é nossa, não sua. Olha o que aconteceu:
        </p>
      </div>

      <div className="error-card">
        <div className="error-card-icon">
          <Icon name="warning-octagon" weight="fill" />
        </div>
        <div>
          <h4>{headline}</h4>
          <p>{body}</p>
          {hint && (
            <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>{hint}</p>
          )}
        </div>
        <div className="error-card-actions">
          <button className="btn btn-secondary btn-sm" onClick={onEdit}>
            <Icon name="pencil-simple" /> Editar prompt
          </button>
          <button className="btn btn-primary btn-sm" onClick={onRetry}>
            <Icon name="arrow-clockwise" weight="bold" /> Tentar de novo
          </button>
        </div>
      </div>
    </div>
  );
}

function extractErrorParts(error: unknown): { headline: string; body: string; hint?: string } {
  if (error instanceof ApiError) {
    const body = error.body;
    if (body && typeof body === "object") {
      const b = body as Record<string, unknown>;
      const detail = (b.detail && typeof b.detail === "object" ? b.detail : b) as Record<string, unknown>;
      const headline = (detail.error_type as string) || (detail.message as string) || "Falha na geração";
      const msg = (detail.error_message as string) || (detail.message as string) || JSON.stringify(detail);
      return { headline, body: msg, hint: `HTTP ${error.status}` };
    }
    return { headline: `HTTP ${error.status}`, body: String(error.body) };
  }
  if (error instanceof Error) {
    return { headline: "Erro inesperado", body: error.message };
  }
  return { headline: "Erro inesperado", body: String(error) };
}
