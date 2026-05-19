import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, generateStream, previewUrl, type QAFinding, type QualityReport } from "../api";
import { humanize, inferSchema, providerLabel, formatTokens } from "../utils/schema";
import Icon from "../components/Icon";
import ScoreBadge from "../components/ScoreBadge";
import ScoreRing from "../components/ScoreRing";

type Tab = "errors" | "warns" | "checks";

export default function Detail() {
  const { name = "" } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const [regenerating, setRegenerating] = useState(false);
  const [regenError, setRegenError] = useState<unknown>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["dashboard", name],
    queryFn: () => api.detail(name),
    enabled: !!name,
  });

  // Lê o resumo do List pra completar campos não presentes no detail
  const { data: summaryList } = useQuery({
    queryKey: ["dashboards"],
    queryFn: api.list,
  });
  const summary = useMemo(
    () => (summaryList ?? []).find((d) => d.project_name === name),
    [summaryList, name],
  );

  const human = humanize(name);
  const schema = inferSchema(name, summary?.description ?? "");

  if (isLoading) {
    return (
      <main className="page page-wide">
        <div className="empty-state">
          <div className="empty-state-icon"><Icon name="spinner-gap" weight="bold" /></div>
          <h3>Carregando…</h3>
        </div>
      </main>
    );
  }

  if (error || !data) {
    return (
      <main className="page page-wide">
        <div className="empty-state">
          <div className="empty-state-icon"><Icon name="warning-octagon" weight="fill" /></div>
          <h3>Não consegui carregar este dashboard</h3>
          <p>{(error as Error)?.message ?? "Detalhe indisponível"}</p>
          <Link className="btn btn-secondary" to="/dashboards">
            <Icon name="arrow-left" weight="bold" /> Voltar
          </Link>
        </div>
      </main>
    );
  }

  async function regenerate() {
    if (!data) return;
    const findings: QAFinding[] = [...data.issues, ...data.warnings];
    const promptHistory = window.prompt(
      "Confirme o prompt original (será reenviado com as correções):",
      summary?.description ?? human,
    );
    if (!promptHistory) return;

    setRegenerating(true);
    setRegenError(null);
    try {
      const result = await generateStream(
        { prompt: promptHistory, fix_issues: findings },
        () => {},
      );
      navigate(`/dashboards/${encodeURIComponent(result.project_name)}`);
    } catch (err) {
      setRegenError(err);
    } finally {
      setRegenerating(false);
    }
  }

  return (
    <main className="page page-wide" data-screen-label={`03 Detalhe · ${human}`}>
      <div className="fade-in">
        <DetailHeader
          name={name}
          human={human}
          schema={schema}
          summary={summary ? {
            provider: providerLabel(summary.provider, summary.model),
            tokens: formatTokens(summary.tokens_in, summary.tokens_out),
          } : undefined}
          score={data.score}
          onRefresh={() => refetch()}
          onRegenerate={regenerate}
          regenerating={regenerating}
        />

        {regenError != null && <RegenError error={regenError} />}

        <div className="detail-grid layout-split">
          <PreviewFrame name={name} />
          <QAPanel report={data} human={human} />
        </div>
      </div>
    </main>
  );
}

// ---------- HEADER ----------

interface DetailHeaderProps {
  name: string;
  human: string;
  schema: string;
  summary?: { provider: string; tokens: string };
  score: number;
  onRefresh: () => void;
  onRegenerate: () => void;
  regenerating: boolean;
}

function DetailHeader({
  name,
  human,
  summary,
  score,
  onRefresh,
  onRegenerate,
  regenerating,
}: DetailHeaderProps) {
  const navigate = useNavigate();
  return (
    <div className="detail-header">
      <a
        className="detail-back"
        onClick={(e) => {
          e.preventDefault();
          navigate("/dashboards");
        }}
        href="/dashboards"
      >
        <Icon name="arrow-left" weight="bold" /> Histórico
      </a>
      <div className="detail-titles">
        <div className="detail-title">
          {human}
          <ScoreBadge score={score} />
        </div>
        <div className="detail-subtitle">
          <span><Icon name="file-text" /> {name}</span>
          {summary && (
            <>
              <span className="sep">·</span>
              <span><Icon name="cpu" /> {summary.provider}</span>
              <span className="sep">·</span>
              <span><Icon name="lightning" /> {summary.tokens} tokens</span>
            </>
          )}
        </div>
      </div>
      <div className="detail-actions">
        <button className="btn btn-secondary btn-sm" onClick={onRefresh}>
          <Icon name="arrow-clockwise" /> Atualizar
        </button>
        <button
          className="btn btn-primary btn-sm"
          onClick={onRegenerate}
          disabled={regenerating}
        >
          <Icon name="sparkle" weight="fill" />
          {regenerating ? "Regenerando…" : "Regenerar com correções"}
        </button>
      </div>
    </div>
  );
}

// ---------- PREVIEW (real iframe) ----------

function PreviewFrame({ name }: { name: string }) {
  return (
    <div className="preview-frame">
      <div className="preview-toolbar">
        <div className="dots"><span /><span /><span /></div>
        <div className="preview-url">
          <Icon name="lock-simple" weight="fill" />
          lumen.kromos.intranet/dashboards/{name}
        </div>
        <button
          className="preview-toolbar-btn"
          title="Recarregar"
          onClick={() => {
            const iframe = document.getElementById("lumen-preview") as HTMLIFrameElement | null;
            if (iframe) iframe.src = iframe.src;
          }}
        >
          <Icon name="arrow-clockwise" />
        </button>
        <a
          className="preview-toolbar-btn"
          href={previewUrl(name)}
          target="_blank"
          rel="noreferrer"
          title="Abrir em nova aba"
        >
          <Icon name="arrow-square-out" />
        </a>
      </div>
      <div className="preview-iframe-body" style={{ padding: 0 }}>
        <iframe
          id="lumen-preview"
          src={previewUrl(name)}
          sandbox="allow-scripts"
          title={`Preview ${name}`}
          style={{
            width: "100%",
            height: "78vh",
            border: 0,
            display: "block",
            background: "white",
          }}
        />
      </div>
    </div>
  );
}

// ---------- QA PANEL ----------

const CODE_CATEGORIES: Record<string, string> = {
  "structure.": "estrutura",
  "path.": "segurança",
  "html.": "html",
  "css.": "css",
  "js.": "javascript",
  "py.": "python",
  "sql.": "sql",
  "cross.": "cross-file",
  "dashboard.": "estrutura",
  "rules.": "regras",
};

function categoryOf(code: string): string {
  for (const [pref, cat] of Object.entries(CODE_CATEGORIES)) {
    if (code.startsWith(pref)) return cat;
  }
  return "qualidade";
}

interface QAPanelProps {
  report: QualityReport;
  human: string;
}

function QAPanel({ report, human }: QAPanelProps) {
  const [tab, setTab] = useState<Tab>(
    report.issues.length > 0 ? "errors" : report.warnings.length > 0 ? "warns" : "checks",
  );
  const modelShort = report.llm?.model?.replace(/^(claude|gpt)-/, "").split("-")[0] ?? "—";
  const tokens = report.llm
    ? formatTokens(report.llm.tokens_in, report.llm.tokens_out)
    : "—";

  const headTitle = report.score >= 90
    ? "Excelente"
    : report.score >= 70
      ? "Aprovado com ressalvas"
      : "Precisa melhorar";

  return (
    <aside className="qa-panel">
      <div className="qa-head">
        <ScoreRing score={report.score} size={64} stroke={6} />
        <div className="qa-head-text">
          <div className="qa-head-eyebrow">Quality Accuracy</div>
          <div className="qa-head-title">{headTitle}</div>
          <div className="qa-head-status">
            Status:{" "}
            <span className={report.passed ? "ok" : "blocked"}>
              {report.passed ? "OK" : "BLOQUEADO"}
            </span>
          </div>
        </div>
      </div>

      <div className="qa-metrics">
        <div className="qa-metric">
          <div className="v">{report.checks_run.length}</div>
          <div className="l">checks</div>
        </div>
        <div className="qa-metric">
          <div className="v">{modelShort}</div>
          <div className="l">modelo</div>
        </div>
        <div className="qa-metric">
          <div className="v">{tokens}</div>
          <div className="l">tokens</div>
        </div>
      </div>

      <div className="qa-tabs">
        <button
          className={`qa-tab tab-errors ${tab === "errors" ? "active" : ""}`}
          onClick={() => setTab("errors")}
        >
          <Icon name="x-circle" weight="fill" /> Erros
          <span className="count">{report.issues.length}</span>
        </button>
        <button
          className={`qa-tab tab-warns ${tab === "warns" ? "active" : ""}`}
          onClick={() => setTab("warns")}
        >
          <Icon name="warning" weight="fill" /> Avisos
          <span className="count">{report.warnings.length}</span>
        </button>
        <button
          className={`qa-tab ${tab === "checks" ? "active" : ""}`}
          onClick={() => setTab("checks")}
        >
          <Icon name="info" weight="fill" /> Checks
          <span className="count">{report.checks_run.length}</span>
        </button>
      </div>

      <div className="qa-findings">
        {tab === "errors" && (report.issues.length > 0
          ? report.issues.map((f, i) => (
              <FindingCard key={i} f={f} severity="error" projectName={human} />
            ))
          : <EmptyFindings kind="errors" />)}
        {tab === "warns" && (report.warnings.length > 0
          ? report.warnings.map((f, i) => (
              <FindingCard key={i} f={f} severity="warn" projectName={human} />
            ))
          : <EmptyFindings kind="warns" />)}
        {tab === "checks" && (
          <div style={{ fontSize: 12, color: "var(--text-sec)", fontFamily: "var(--font-mono)", lineHeight: 1.6 }}>
            {report.checks_run.map((c, i) => (
              <div key={i}>· {c}</div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}

function FindingCard({
  f,
  severity,
}: {
  f: QAFinding;
  severity: "error" | "warn";
  projectName: string;
}) {
  const sevIcon = severity === "error" ? "x-circle" : "warning";
  const sevClass = severity === "error" ? "error" : "warn";
  return (
    <div className={`qa-finding ${sevClass}`}>
      <div className="qa-finding-sev">
        <Icon name={sevIcon} weight="fill" />
      </div>
      <div className="qa-finding-body">
        <div className="qa-finding-head">
          <span className="qa-finding-code">{f.code}</span>
          <span className="qa-finding-cat">{categoryOf(f.code)}</span>
        </div>
        <div className="qa-finding-msg">{f.message}</div>
        <div className="qa-finding-actions">
          {f.file && (
            <span className="qa-finding-file">
              <Icon name="file-text" /> {f.file}
            </span>
          )}
          <button className="btn btn-ghost btn-sm">
            <Icon name="eye-slash" /> Ignorar
          </button>
          <button className="btn btn-primary btn-sm" style={{ padding: "6px 11px" }}>
            <Icon name="sparkle" weight="fill" /> Corrigir só isso
          </button>
        </div>
      </div>
    </div>
  );
}

function EmptyFindings({ kind }: { kind: "errors" | "warns" }) {
  const msg = kind === "errors"
    ? "Nenhum erro bloqueante. Pode publicar tranquila."
    : "Nenhum aviso. A IA arrasou dessa vez.";
  return (
    <div className="qa-findings-empty">
      <Icon name="check-circle" weight="fill" />
      <p>{msg}</p>
    </div>
  );
}

function RegenError({ error }: { error: unknown }) {
  let msg = "Erro inesperado.";
  if (error instanceof ApiError) {
    if (typeof error.body === "object" && error.body) {
      msg = JSON.stringify(error.body);
    } else {
      msg = String(error.body);
    }
  } else if (error instanceof Error) {
    msg = error.message;
  }
  return (
    <div
      className="qa-finding error"
      style={{ marginBottom: 14 }}
    >
      <div className="qa-finding-sev"><Icon name="warning-octagon" weight="fill" /></div>
      <div className="qa-finding-body">
        <div className="qa-finding-msg">Não consegui regenerar agora.</div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>{msg}</div>
      </div>
    </div>
  );
}
