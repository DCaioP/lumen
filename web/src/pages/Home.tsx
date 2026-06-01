import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ApiError,
  api,
  generateStream,
  type GenerateRequest,
  type SelectedAnalysis,
  type StreamEvent,
  type ValidateResponse,
} from "../api";
import Icon from "../components/Icon";
import LumenPet, { type LumenMood } from "../components/LumenPet";

const GEN_STAGES = [
  { id: "queued",  name: "Na fila",              icon: "queue",            dur: 1.2 },
  { id: "schema",  name: "Consultando schema",   icon: "database",         dur: 3.5 },
  { id: "qval",    name: "Validando queries",    icon: "magnifying-glass", dur: 8   },
  { id: "ai",      name: "Gerando com IA",       icon: "sparkle",          dur: 18  },
  { id: "qa",      name: "Validando qualidade",  icon: "shield-check",     dur: 6   },
  { id: "write",   name: "Gravando arquivos",    icon: "floppy-disk",      dur: 1.8 },
  { id: "done",    name: "Concluído",            icon: "check",            dur: 0   },
] as const;

// Mapeamento do estado vindo do SSE do backend -> índice da timeline visual.
const STATE_TO_STAGE: Record<string, number> = {
  queued: 0,
  querying_schema: 1,
  validating_queries: 2,
  generating: 3,
  qa_running: 4,
  writing: 5,
  done: 6,
};

type LogLvl = "info" | "tool" | "sql" | "qa" | "ok" | "warn" | "error";

interface LogLine {
  key: string;
  ts: string;
  lvl: LogLvl;
  msg: string;
}

type DiscoveryTone = "find" | "ok" | "win" | "warn";
interface Discovery {
  id: number;
  icon: string;
  text: string;
  tone: DiscoveryTone;
}

const VIBES: Record<number, string[]> = {
  0: [
    "Reservando um cantinho na fila…",
    "Acordando o orquestrador…",
    "Aquecendo os motores…",
  ],
  1: [
    "Vasculhando o catálogo do Protheus…",
    "Caçando tabelas relacionadas…",
    "Cruzando chaves estrangeiras…",
    "Lendo metadados das tabelas…",
  ],
  2: [
    "Escrevendo a SQL pra cada análise…",
    "Rodando contra o banco pra ver se passa…",
    "Se quebrar, eu refaço com o erro em mãos…",
    "Iterando até a query bater…",
  ],
  3: [
    "Pensando na melhor visualização…",
    "Decidindo entre barra ou linha…",
    "Hmm, isso aqui tem uma sazonalidade interessante…",
    "Escolhendo as cores certas…",
  ],
  4: [
    "Conferindo se o gráfico tem alma…",
    "Validando integridade dos arquivos…",
    "Lendo o JS linha por linha…",
    "Auditando endpoints…",
  ],
  5: [
    "Empacotando o dashboard…",
    "Carimbando o quality report…",
    "Quase lá!",
  ],
  6: ["Pronto! 🎉"],
};

function moodFromStage(stageIdx: number, hasError: boolean): LumenMood {
  if (hasError) return "sad";
  if (stageIdx >= 6) return "happy";
  if (stageIdx === 5) return "writing";
  if (stageIdx === 3) return "thinking";
  return "scanning";
}

const VIBES_VALIDATING = [
  "Lendo seu pedido com calma…",
  "Procurando tabelas no Protheus…",
  "Pedindo queries candidatas pra LLM…",
  "Testando cada query no banco…",
  "Conferindo se as colunas existem…",
  "Cheirando o schema…",
  "Quase lá, validando integridade…",
];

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

type Mode = "idle" | "validating" | "validated" | "gen" | "error";

export default function Home() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>("idle");
  const [prompt, setPrompt] = useState("");
  const [provider, setProvider] = useState<(typeof PROVIDERS)[number]["name"]>("Padrão");

  const [validation, setValidation] = useState<ValidateResponse | null>(null);
  const [selectedAnalyses, setSelectedAnalyses] = useState<SelectedAnalysis[]>([]);
  const [maxQueries, setMaxQueries] = useState<number>(4);

  function toggleAnalysis(table: string, opt: { id: string; title: string; hint: string }) {
    setSelectedAnalyses((prev) => {
      const idx = prev.findIndex((s) => s.table === table && s.analysis_id === opt.id);
      if (idx >= 0) {
        const next = prev.slice();
        next.splice(idx, 1);
        return next;
      }
      return [...prev, { table, analysis_id: opt.id, title: opt.title, hint: opt.hint }];
    });
  }

  const [stageIdx, setStageIdx] = useState(0);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [discoveries, setDiscoveries] = useState<Discovery[]>([]);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const abortRef = useRef<AbortController | null>(null);
  const discoveryIdRef = useRef(0);

  function pushDiscovery(d: Omit<Discovery, "id">) {
    discoveryIdRef.current += 1;
    setDiscoveries((D) => [...D, { ...d, id: discoveryIdRef.current }]);
  }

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
      case "validating_queries":
        pushLog({
          lvl: "info",
          msg: `Vou validar ${p.count ?? "?"} query(s) — uma por análise escolhida.`,
        });
        break;
      case "query_planned":
        pushLog({
          lvl: "sql",
          msg: `Planejei: ${String(p.title ?? p.analysis_id ?? "query")}`,
        });
        break;
      case "query_attempt": {
        const attempt = Number(p.attempt ?? 1);
        const ok = Boolean(p.ok);
        const title = String(p.title ?? p.analysis_id ?? "query");
        if (ok) {
          pushLog({
            lvl: "ok",
            msg: `Tentativa ${attempt} ok · ${title}`,
          });
        } else {
          pushLog({
            lvl: "warn",
            msg: `Tentativa ${attempt} falhou em ${title}${p.error ? `: ${String(p.error).slice(0, 120)}` : ""}`,
          });
          if (attempt === 1) {
            pushDiscovery({
              icon: "arrow-clockwise",
              text: `Refazendo a query "${title}" com o erro em mãos`,
              tone: "warn",
            });
          }
        }
        break;
      }
      case "query_ok":
        pushLog({
          lvl: "ok",
          msg: `✓ ${String(p.title ?? "query")} · ${p.row_count ?? "?"} linha(s)`,
        });
        pushDiscovery({
          icon: "check-circle",
          text: `"${String(p.title ?? "Análise")}" validada`,
          tone: "ok",
        });
        break;
      case "query_failed":
        pushLog({
          lvl: "error",
          msg: `✗ ${String(p.title ?? "query")} esgotou ${p.attempts ?? "?"} tentativas`,
        });
        pushDiscovery({
          icon: "x-circle",
          text: `"${String(p.title ?? "Análise")}" não conseguiu validar`,
          tone: "warn",
        });
        break;
      case "validating_queries_failed":
        pushLog({
          lvl: "warn",
          msg: `Não consegui planejar as queries: ${String(p.error ?? "erro").slice(0, 160)}`,
        });
        break;
      case "generating":
        pushLog({ lvl: "info", msg: `${p.schema_hints_count ?? 0} tabela(s) injetadas no contexto.` });
        if (typeof p.validated_queries_count === "number" && p.validated_queries_count > 0) {
          pushLog({
            lvl: "ok",
            msg: `Reaproveitando ${p.validated_queries_count} query(s) já validada(s).`,
          });
        }
        pushLog({ lvl: "ai" as LogLvl, msg: "Modelo desenhando o dashboard. Pode demorar 30-90s…" });
        if (typeof p.schema_hints_count === "number" && p.schema_hints_count > 0) {
          pushDiscovery({
            icon: "magnifying-glass",
            text: `Encontrei ${p.schema_hints_count} tabela${p.schema_hints_count === 1 ? "" : "s"} relevantes`,
            tone: "find",
          });
        }
        break;
      case "qa_running":
        pushLog({ lvl: "ok", msg: `Dashboard recebido (${p.files ?? "?"} arquivo(s)). Rodando QA…` });
        if (typeof p.files === "number" && p.files > 0) {
          pushDiscovery({
            icon: "package",
            text: `${p.files} arquivo${p.files === 1 ? "" : "s"} gerado${p.files === 1 ? "" : "s"}`,
            tone: "ok",
          });
        }
        break;
      case "writing":
        pushLog({ lvl: "ok", msg: `Score final ${p.score ?? "?"}/100. Gravando…` });
        if (typeof p.score === "number") {
          pushDiscovery({
            icon: "target",
            text: `Qualidade ${p.score}/100`,
            tone: p.score >= 80 ? "win" : "warn",
          });
        }
        break;
      case "done":
        pushLog({ lvl: "ok", msg: "✨ Dashboard pronto. Abrindo preview…" });
        break;
      case "error":
        pushLog({ lvl: "error", msg: String(p.message ?? p.error_message ?? "erro desconhecido") });
        break;
    }
  }

  /** Fase 1: pinga o backend pra confirmar tabelas e dados antes de gastar LLM. */
  async function startValidation() {
    if (!prompt.trim()) return;
    setMode("validating");
    setValidation(null);
    setSelectedAnalyses([]);
    setError(null);
    try {
      const result = await api.validate(prompt.trim(), { max_queries: maxQueries });
      setValidation(result);
      setMode("validated");
    } catch (err) {
      setError(err);
      setMode("error");
    }
  }

  /** Fase 2: dispara o stream de geração com o prompt já validado. */
  async function confirmAndGenerate() {
    if (!prompt.trim()) return;
    setMode("gen");
    setLogs([]);
    setDiscoveries([]);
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
      selected_analyses: selectedAnalyses.length > 0 ? selectedAnalyses : undefined,
    };

    try {
      const result = await generateStream(body, handleEvent, abortRef.current.signal);
      setTimeout(() => {
        setMode("idle");
        setPrompt("");
        setValidation(null);
        setSelectedAnalyses([]);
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
    setValidation(null);
    setSelectedAnalyses([]);
  }

  function backToEdit() {
    setMode("idle");
    setValidation(null);
    setSelectedAnalyses([]);
    setError(null);
  }

  return (
    <main className="page" data-screen-label={`01 Home · ${mode}`}>
      {mode === "idle" && (
        <HomeIdle
          prompt={prompt}
          setPrompt={setPrompt}
          provider={provider}
          setProvider={setProvider}
          maxQueries={maxQueries}
          setMaxQueries={setMaxQueries}
          onStart={startValidation}
        />
      )}
      {mode === "validating" && <HomeValidating prompt={prompt} />}
      {mode === "validated" && validation && (
        <HomeValidated
          prompt={prompt}
          validation={validation}
          selectedAnalyses={selectedAnalyses}
          onToggleAnalysis={toggleAnalysis}
          onConfirm={confirmAndGenerate}
          onBack={backToEdit}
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
          discoveries={discoveries}
          onCancel={cancel}
        />
      )}
      {mode === "error" && (
        <HomeErrorView
          error={error}
          onRetry={startValidation}
          onEdit={backToEdit}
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
  maxQueries: number;
  setMaxQueries: (n: number) => void;
  onStart: () => void;
}

function HomeIdle({ prompt, setPrompt, provider, setProvider, maxQueries, setMaxQueries, onStart }: IdleProps) {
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
          {greeting}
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
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (prompt.trim()) onStart();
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
            <MaxQueriesPill value={maxQueries} setValue={setMaxQueries} />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span className="prompt-char-count">
              {prompt.length > 0 ? `${prompt.length} car.` : "⏎ pra gerar · ⇧ + ⏎ nova linha"}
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

function MaxQueriesPill({ value, setValue }: { value: number; setValue: (n: number) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function close(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const options = [1, 2, 3, 4, 5, 6];
  return (
    <div style={{ position: "relative" }} ref={ref}>
      <button
        className="prompt-pill"
        onClick={() => setOpen(!open)}
        title="Quantas SELECTs o LLM deve propor e validar"
      >
        <Icon name="list-numbers" />
        {value} SELECT{value > 1 ? "s" : ""}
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
            minWidth: 200,
            padding: 6,
            boxShadow: "var(--shadow-lg)",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--text-sec)", padding: "6px 10px 4px" }}>
            Validar quantas SELECTs?
          </div>
          {options.map((n) => {
            const active = value === n;
            return (
              <button
                key={n}
                onClick={() => {
                  setValue(n);
                  setOpen(false);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  width: "100%",
                  padding: "7px 10px",
                  border: "none",
                  background: active
                    ? "color-mix(in oklab, var(--primary) 10%, transparent)"
                    : "transparent",
                  borderRadius: 7,
                  cursor: "pointer",
                  textAlign: "left",
                  color: "var(--text-main)",
                  font: "inherit",
                  fontSize: 13,
                }}
              >
                <span style={{ flex: 1, fontWeight: active ? 600 : 500 }}>
                  {n} SELECT{n > 1 ? "s" : ""}
                </span>
                {active && <Icon name="check" weight="bold" style={{ color: "var(--primary)" }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- VALIDATING / VALIDATED (Fase 1) ----------

function HomeValidating({ prompt }: { prompt: string }) {
  const [vibeIdx, setVibeIdx] = useState(0);
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    const v = window.setInterval(
      () => setVibeIdx((i) => (i + 1) % VIBES_VALIDATING.length),
      2400,
    );
    const p = window.setInterval(() => setPulse((n) => n + 1), 1600);
    return () => {
      window.clearInterval(v);
      window.clearInterval(p);
    };
  }, []);

  return (
    <div className="fade-in" data-screen-label="01a Home · Validando">
      <div className="home-hero" style={{ marginBottom: 24 }}>
        <div className="home-greeting">
          <span className="dot" /> Validando dados…
        </div>
        <h1 className="page-title" style={{ fontSize: 36 }}>
          Confirmando o que vai ser <em>consultado</em>…
        </h1>
        <p className="page-lead" style={{ fontSize: 15 }}>
          <strong style={{ color: "var(--text-main)" }}>"{prompt}"</strong>
        </p>
      </div>
      <div className="validating-stage">
        <LumenPet mood="scanning" pulseKey={pulse} size={88} />
        <h3 className="validating-title">Pingando Protheus e mapeando tabelas</h3>
        <span key={vibeIdx} className="stage-vibe validating-vibe">
          {VIBES_VALIDATING[vibeIdx]}
        </span>
        <p className="validating-foot">
          Não vou gastar LLM até confirmarmos que os dados existem.
        </p>
      </div>
    </div>
  );
}

interface ValidatedProps {
  prompt: string;
  validation: ValidateResponse;
  selectedAnalyses: SelectedAnalysis[];
  onToggleAnalysis: (table: string, opt: { id: string; title: string; hint: string }) => void;
  onConfirm: () => void;
  onBack: () => void;
}

function HomeValidated({
  prompt,
  validation,
  selectedAnalyses,
  onToggleAnalysis,
  onConfirm,
  onBack,
}: ValidatedProps) {
  const reachableTables = validation.tables.filter((t) => t.reachable);
  const reachableCount = reachableTables.length;
  const hasTables = validation.tables.length > 0;
  const totalAnalyses = validation.tables.reduce((a, t) => a + (t.analyses?.length ?? 0), 0);
  const tablesPicked = new Set(selectedAnalyses.map((s) => s.table)).size;
  const canConfirm = selectedAnalyses.length > 0 || (validation.ready && totalAnalyses === 0);

  return (
    <div className="fade-in" data-screen-label="01b Home · Discovery">
      <div className="home-hero" style={{ marginBottom: 24 }}>
        <div className="home-greeting">
          <Icon
            name={validation.ready ? "compass" : "warning"}
            weight="fill"
            style={{ color: validation.ready ? "var(--prisma-orange)" : "var(--warning)" }}
          />{" "}
          {validation.ready
            ? `Encontrei ${reachableCount} tabela${reachableCount === 1 ? "" : "s"} no banco`
            : "Tabelas não responderam — confira o banco"}
        </div>
        <h1 className="page-title" style={{ fontSize: 36 }}>
          O que você quer <em>analisar</em>?
        </h1>
        <p className="page-lead" style={{ fontSize: 15 }}>
          <strong style={{ color: "var(--text-main)" }}>"{prompt}"</strong>
        </p>
        <p className="page-lead" style={{ fontSize: 13, marginTop: 6, color: "var(--text-sec)" }}>
          Cliquei nas tabelas e te mostro as análises que dá pra fazer. Escolha
          quantas quiser — depois eu gero a SQL e valido cada uma.
        </p>
      </div>

      <div className="discovery-stats">
        <Stat label="Tabelas" value={validation.tables.length} />
        <Stat label="Alcançáveis" value={`${reachableCount}/${validation.tables.length || "—"}`} />
        <Stat label="Análises sugeridas" value={totalAnalyses || "—"} />
        <Stat
          label="Selecionadas"
          value={selectedAnalyses.length}
          highlight={selectedAnalyses.length > 0}
        />
      </div>

      {!hasTables && (
        <div className="empty-state" style={{ padding: 16, marginTop: 12 }}>
          <p style={{ margin: 0 }}>
            Não detectei nenhuma tabela conhecida no prompt. Posso gerar mesmo
            assim, mas o LLM vai escolher tabelas sem ajuda do catálogo.
          </p>
        </div>
      )}

      {hasTables && (
        <div className="discovery-grid">
          {validation.tables.map((t) => (
            <TableDiscoveryCard
              key={t.name}
              t={t}
              selectedIds={new Set(
                selectedAnalyses.filter((s) => s.table === t.name).map((s) => s.analysis_id),
              )}
              onToggle={(opt) => onToggleAnalysis(t.name, opt)}
            />
          ))}
        </div>
      )}

      {validation.warnings.length > 0 && (
        <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 6 }}>
          {validation.warnings.map((w, i) => (
            <div
              key={i}
              style={{
                display: "flex",
                gap: 8,
                alignItems: "flex-start",
                fontSize: 12,
                color: "var(--text-sec)",
                padding: "8px 10px",
                background: "color-mix(in oklab, var(--warning) 8%, transparent)",
                borderRadius: 6,
              }}
            >
              <Icon name="warning" weight="fill" style={{ color: "var(--warning)", marginTop: 2 }} />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      <div className="discovery-actions">
        <div className="discovery-counter">
          {selectedAnalyses.length === 0
            ? totalAnalyses > 0
              ? "Selecione ao menos uma análise para gerar."
              : "Sem análises — vou gerar no fluxo livre."
            : `${selectedAnalyses.length} análise${selectedAnalyses.length === 1 ? "" : "s"} em ${tablesPicked} tabela${tablesPicked === 1 ? "" : "s"}.`}
        </div>
        <button className="btn btn-secondary" onClick={onBack}>
          <Icon name="arrow-left" /> Editar prompt
        </button>
        <button
          className="btn btn-primary btn-lg"
          onClick={onConfirm}
          disabled={!canConfirm}
        >
          <Icon name="sparkle" weight="fill" />
          Gerar dashboard
        </button>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  highlight,
}: {
  label: string;
  value: number | string;
  highlight?: boolean;
}) {
  return (
    <div className={`discovery-stat ${highlight ? "hl" : ""}`}>
      <div className="discovery-stat-label">{label}</div>
      <div className="discovery-stat-value">{value}</div>
    </div>
  );
}

function TableDiscoveryCard({
  t,
  selectedIds,
  onToggle,
}: {
  t: import("../api").TableValidation;
  selectedIds: Set<string>;
  onToggle: (opt: { id: string; title: string; hint: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const statusIcon = t.reachable ? "check-circle" : "x-circle";
  const statusColor = t.reachable ? "var(--success)" : "var(--danger)";
  const hasRealCols = t.real_columns.length > 0;
  const sampleColumns = t.sample_rows[0] ? Object.keys(t.sample_rows[0]).slice(0, 6) : [];

  return (
    <div className={`discovery-card-table ${t.reachable ? "" : "is-down"}`}>
      <div className="discovery-card-head">
        <Icon
          name={statusIcon}
          weight="fill"
          style={{ color: statusColor, fontSize: 18, flexShrink: 0 }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
            <strong style={{ fontFamily: "var(--font-mono)", fontSize: 14 }}>{t.name}</strong>
            <span style={{ fontSize: 12, color: "var(--text-sec)" }}>{t.description}</span>
            {t.sample_row_count != null && (
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                · {t.sample_row_count >= 100 ? "100+" : t.sample_row_count} linha{t.sample_row_count === 1 ? "" : "s"}
              </span>
            )}
          </div>
          {t.summary && (
            <div className="discovery-card-summary">{t.summary}</div>
          )}
        </div>
        {(hasRealCols || sampleColumns.length > 0) && (
          <button
            className="discovery-card-toggle"
            onClick={() => setOpen((o) => !o)}
            title={open ? "Esconder detalhes" : "Ver colunas e amostra"}
          >
            <Icon name={open ? "caret-up" : "caret-down"} />
            {open ? "Menos" : "Detalhes"}
          </button>
        )}
      </div>

      {open && (
        <div className="discovery-card-detail">
          {hasRealCols && (
            <div className="discovery-card-cols">
              <span className="discovery-card-label">Colunas</span>{" "}
              {t.real_columns.slice(0, 16).join(" · ")}
              {t.real_columns.length > 16 && <span> · +{t.real_columns.length - 16}</span>}
            </div>
          )}
          {sampleColumns.length > 0 && (
            <div className="discovery-card-sample">
              <div className="discovery-card-label">Amostra</div>
              <div style={{ overflowX: "auto" }}>
                <table>
                  <thead>
                    <tr>
                      {sampleColumns.map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {t.sample_rows.slice(0, 3).map((row, i) => (
                      <tr key={i}>
                        {sampleColumns.map((c) => (
                          <td key={c}>{row[c] == null ? "—" : String(row[c])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {t.analyses && t.analyses.length > 0 && (
        <div className="discovery-analyses">
          <div className="discovery-card-label">O que dá pra fazer</div>
          <div className="discovery-chips">
            {t.analyses.map((opt) => {
              const picked = selectedIds.has(opt.id);
              return (
                <button
                  key={opt.id}
                  className={`discovery-chip ${picked ? "picked" : ""}`}
                  onClick={() => onToggle(opt)}
                  title={opt.hint}
                >
                  <Icon name={picked ? "check" : "plus"} weight="bold" />
                  <span>
                    <span className="discovery-chip-title">{opt.title}</span>
                    {opt.hint && <span className="discovery-chip-hint">{opt.hint}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {t.error && (
        <div className="discovery-card-error">
          <Icon name="warning-octagon" weight="fill" /> {t.error}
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
  discoveries: Discovery[];
  onCancel: () => void;
}

function HomeGenerating({ prompt, provider, stageIdx, elapsed, remaining, logs, discoveries, onCancel }: GenProps) {
  const mood = moodFromStage(stageIdx, false);
  const vibes = VIBES[stageIdx] ?? [];
  const [vibeIdx, setVibeIdx] = useState(0);

  useEffect(() => {
    setVibeIdx(0);
    if (vibes.length <= 1) return;
    const id = window.setInterval(() => {
      setVibeIdx((i) => (i + 1) % vibes.length);
    }, 2800);
    return () => window.clearInterval(id);
  }, [stageIdx, vibes.length]);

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
          <LumenPet mood={mood} pulseKey={logs.length} size={56} />
          <div className="gen-header-text">
            <div className="gen-header-title">Trabalho em andamento</div>
            <div className="gen-header-sub">
              Etapa <strong>{stageIdx + 1}/{GEN_STAGES.length}</strong>
              {" · "}provedor <strong>{provider === "Padrão" ? "Anthropic" : provider}</strong>
            </div>
          </div>
          {discoveries.length > 0 && (
            <div className="discovery-feed">
              {discoveries.slice(-3).map((d) => (
                <div key={d.id} className={`discovery-card tone-${d.tone}`}>
                  <span className="ico"><Icon name={d.icon} weight="bold" /></span>
                  <span>{d.text}</span>
                </div>
              ))}
            </div>
          )}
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
                  {state === "active" && vibes.length > 0 && (
                    <span key={vibeIdx} className="stage-vibe">{vibes[vibeIdx]}</span>
                  )}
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
