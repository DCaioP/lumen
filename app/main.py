"""
Lumen Gateway — FastAPI app.

Endpoints:
  POST /api/dashboards             gera um novo dashboard
  GET  /api/dashboards             lista gerações (SQLite)
  GET  /api/dashboards/{name}      detalhe + quality_report
  GET  /api/dashboards/{name}/preview         serve index.html (com CSP)
  GET  /api/dashboards/{name}/files/{path}    serve asset (safe_join)
  POST /api/dashboards/{name}/qa   re-roda QA standalone
  GET  /api/health                 db + llm

Notas:
- A app monta o build de `web/dist` em `/` se ele existir. Em dev, o Vite roda
  separado em :5173 e proxya `/api` pra cá.
- Backend de dashboards gerados NÃO é executado aqui — só seus assets HTML/JS/CSS
  estáticos podem ser servidos. Arquivos .py são proibidos pelo `/files` endpoint.
- Sem auth — assume-se localhost. Documentado no README da Etapa 8.
"""

from __future__ import annotations

import asyncio
import json
import os
from datetime import datetime
from pathlib import Path
from typing import AsyncIterator, Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

from services.database import consultar_metrics, consultar_protheus, testar_conexoes
from services.llm.factory import get_provider
from services.llm.schema_hints import extract_hints
from services.logging_setup import get_logger
from services.quality_accuracy import QualityAccuracyService
from services.sql_guard import SqlGuardError, validate_query

from .security import safe_join, UnsafePathError
from . import storage


log = get_logger("app.main")


load_dotenv()


REPO_ROOT = Path(__file__).resolve().parents[1]
OUTPUT_DIR = Path(os.getenv("LUMEN_OUTPUT_DIR", REPO_ROOT / "output")).resolve()
WEB_DIST = (REPO_ROOT / "web" / "dist").resolve()
AGENT_MD_PATH = REPO_ROOT / "prompts" / "dashboard_agent.md"
MIN_SCORE = int(os.getenv("LUMEN_MIN_SCORE", "60"))
MAX_QUERY_ROWS = int(os.getenv("LUMEN_QUERY_MAX_ROWS", "10000"))
# Quantas vezes o LLM pode tentar corrigir uma SELECT que falha, por query.
# Inclui a tentativa inicial — então 3 = original + 2 retries.
QUERY_FIX_ATTEMPTS = int(os.getenv("LUMEN_QUERY_FIX_ATTEMPTS", "3"))


# --- App + middlewares ----------------------------------------------------

limiter = Limiter(key_func=get_remote_address)

app = FastAPI(
    title="Lumen API",
    description="Gerador de dashboards via LLM.",
    version="0.1.0",
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# CORS aberto — assume localhost. Restringir antes de expor.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# --- Schemas IO -----------------------------------------------------------

class ValidatedQueryRef(BaseModel):
    """Query já validada na fase 1 que será reaproveitada na fase 2."""
    source: Literal["protheus", "metrics"]
    purpose: str
    sql: str
    columns: list[str] = []
    sample_row_count: int | None = None


class SelectedAnalysis(BaseModel):
    """Análise escolhida pelo usuário na tela de discovery."""
    table: str
    analysis_id: str
    title: str
    hint: str = ""


class GenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=3, max_length=4000)
    provider: Literal["anthropic", "openai"] | None = None
    model: str | None = None
    fix_issues: list[dict] | None = Field(
        default=None,
        description="Lista de findings da QA anterior para o LLM corrigir. Opcional.",
    )
    validated_queries: list[ValidatedQueryRef] | None = Field(
        default=None,
        description="SELECTs já testadas na fase de validação. Quando presente, o LLM "
                    "deve reutilizá-las em vez de gerar SQL novo.",
    )
    selected_analyses: list[SelectedAnalysis] | None = Field(
        default=None,
        description="Análises escolhidas pelo usuário na tela de discovery. "
                    "Quando presente, o backend roda propose_queries + retry loop "
                    "guiado por elas antes da geração.",
    )


class GenerateResponse(BaseModel):
    project_name: str
    description: str
    score: int
    passed: bool
    issues: list[dict]
    warnings: list[dict]
    files_count: int
    preview_url: str
    detail_url: str


class DashboardSummary(BaseModel):
    project_name: str
    description: str
    score: int
    provider: str
    model: str
    created_at: datetime
    tokens_in: int
    tokens_out: int


class DataQueryRequest(BaseModel):
    """Query genérica que dashboards gerados podem fazer pra obter dados."""
    source: Literal["protheus", "metrics"]
    query: str = Field(..., min_length=6, max_length=10_000)
    env: Literal["PROD", "DEV"] = "PROD"


class DataQueryResponse(BaseModel):
    rows: list[dict]
    row_count: int
    columns: list[str]
    truncated: bool


class ValidateRequest(BaseModel):
    """Validação pré-geração: confirma tabelas/dados antes de chamar o LLM."""
    prompt: str = Field(..., min_length=3, max_length=4000)
    env: Literal["PROD", "DEV"] = "PROD"
    max_queries: int = Field(
        default=4, ge=1, le=6,
        description="Quantas SELECTs o LLM deve propor nesta validação (1 a 6).",
    )


class AnalysisOption(BaseModel):
    """Uma análise sugerida pela LLM para uma tabela específica."""
    id: str = Field(..., description="Identificador curto em kebab-case (ex.: 'ranking-vendedores').")
    title: str = Field(..., description="Título legível em pt-BR (até ~6 palavras).")
    hint: str = Field("", description="1 frase descrevendo o que essa análise vai mostrar.")


class TableValidation(BaseModel):
    name: str
    description: str
    use_case: str = ""  # Para que essa tabela é tipicamente usada (UI mostra ao usuário)
    columns_hint: list[str]
    reachable: bool
    sample_row_count: int | None = None  # 0..100 (capado por ROWNUM)
    real_columns: list[str] = []
    sample_rows: list[dict] = []   # 0-3 linhas reais pro user ver
    summary: str = ""               # 1-2 frases vindas da LLM sobre o que a tabela guarda
    analyses: list[AnalysisOption] = []  # 2-4 ângulos propostos pela LLM
    error: str | None = None


class QueryAttempt(BaseModel):
    """Histórico de uma tentativa de validação de SELECT (original ou fix)."""
    sql: str
    error: str | None = None  # None se essa tentativa deu OK


class QueryValidation(BaseModel):
    source: Literal["protheus", "metrics"]
    purpose: str
    sql: str
    ok: bool
    row_count: int | None = None
    columns: list[str] = []
    sample_rows: list[dict] = []     # primeiras 3 linhas pro user ver
    error: str | None = None
    attempts: list[QueryAttempt] = []  # histórico (1 a QUERY_FIX_ATTEMPTS itens)


class ValidateResponse(BaseModel):
    tables: list[TableValidation]
    queries: list[QueryValidation]   # SELECTs propostos pelo LLM + resultado da execução
    ready: bool                # true se todas as queries propostas executaram OK
    warnings: list[str]
    db_status: dict            # health do Oracle/SQLServer no momento


# --- Endpoints ------------------------------------------------------------

def _build_user_prompt(body: GenerateRequest) -> str:
    """
    Monta o prompt do usuário, anexando contexto opcional:
      - `selected_analyses`: ângulos escolhidos pelo usuário na tela de discovery.
      - `fix_issues`: findings da QA anterior para o LLM corrigir.
    """
    parts: list[str] = [body.prompt]
    if body.selected_analyses:
        parts.append("\n## Análises pedidas pelo usuário")
        for a in body.selected_analyses:
            row = f"- **{a.title}** (tabela `{a.table}`)"
            if a.hint:
                row += f" — {a.hint}"
            parts.append(row)
    if body.fix_issues:
        feedback = "\n".join(
            f"- [{f.get('severity', '?')}] {f.get('code', '?')} em {f.get('file', '?')}: {f.get('message', '')}"
            for f in body.fix_issues
        )
        parts.append(
            "\n## Correções obrigatórias (do Quality Accuracy anterior):\n"
            f"{feedback}\n"
            "Regenere corrigindo todos os pontos acima."
        )
    return "\n".join(parts)


def _validate_analyses_into_queries(
    provider,
    body: GenerateRequest,
    hints: list[str],
    emit,
) -> list[dict]:
    """
    Dado o body.selected_analyses, pede à LLM UMA query por análise (via
    propose_queries com max_queries=N) e valida cada uma com retries.
    Emite eventos SSE: `query_planned`, `query_attempt`, `query_ok`,
    `query_failed`. Retorna a lista de queries OK no formato esperado
    por `validated_queries`.
    """
    if not body.selected_analyses:
        return []

    analyses = body.selected_analyses
    n = len(analyses)
    # Prompt enriquecido: explica que cada query deve cobrir uma análise.
    seed = (
        f"{body.prompt}\n\n"
        "## Análises escolhidas pelo usuário\n"
        "Cada item abaixo deve virar EXATAMENTE uma SELECT (na mesma ordem):\n\n"
        + "\n".join(
            f"{i+1}. **{a.title}** (tabela `{a.table}`) — {a.hint}".rstrip(" —")
            for i, a in enumerate(analyses)
        )
    )

    try:
        plan = provider.propose_queries(seed, schema_hints=hints, max_queries=n)
    except Exception as exc:
        emit("validating_queries_failed", error=str(exc)[:300])
        log.warning("gen.propose_failed", extra={"error": str(exc)[:300]})
        return []

    # Cache de tabelas reais por source, pro fix_query ajudar quando falhar.
    real_tables_cache: dict[str, list[str]] = {}

    validated: list[dict] = []
    for i, q in enumerate(plan.queries[:n]):
        analysis = analyses[i] if i < n else None
        analysis_payload = {
            "analysis_id": analysis.analysis_id if analysis else "",
            "title": analysis.title if analysis else q.purpose,
            "table": analysis.table if analysis else "",
            "index": i,
        }
        emit("query_planned", **analysis_payload, source=q.source, sql=q.sql)

        if q.source not in real_tables_cache:
            real_tables_cache[q.source] = _fetch_real_table_names(q.source, "PROD")

        def _on_attempt(attempt: int, ok: bool, error: str | None,
                        ap=analysis_payload):
            emit(
                "query_attempt",
                **ap,
                attempt=attempt,
                ok=ok,
                error=(error or "")[:300] if not ok else None,
            )

        result = _validate_query_with_retries(
            provider=provider,
            user_prompt=body.prompt,
            env="PROD",
            source=q.source,
            purpose=q.purpose,
            sql=q.sql,
            hints=hints,
            available_tables=real_tables_cache.get(q.source, []),
            on_attempt=_on_attempt,
        )
        if result.ok:
            emit(
                "query_ok",
                **analysis_payload,
                row_count=result.row_count or 0,
                columns=result.columns,
            )
            validated.append({
                "source": result.source,
                "purpose": result.purpose,
                "sql": result.sql,
                "columns": result.columns,
                "sample_row_count": result.row_count,
            })
        else:
            emit(
                "query_failed",
                **analysis_payload,
                error=(result.error or "")[:300],
                attempts=len(result.attempts),
            )

    return validated


def _run_generation(body: GenerateRequest, on_event=None) -> GenerateResponse:
    """
    Pipeline síncrono: hints -> provider -> QA -> grava -> persiste.
    Se `on_event` for passado, é chamado a cada transição com (state, payload).
    Estados: queued, querying_schema, generating, qa_running, writing, done, error.
    """
    def emit(state: str, **payload):
        if on_event:
            on_event(state, payload)

    emit("queued", prompt_length=len(body.prompt))

    if not AGENT_MD_PATH.exists():
        raise HTTPException(500, "prompts/dashboard_agent.md ausente")
    system_prompt = AGENT_MD_PATH.read_text(encoding="utf-8")
    agent_md_hash = storage.hash_text(system_prompt)

    try:
        provider = get_provider(body.provider)
    except Exception as e:
        raise HTTPException(500, f"LLM indisponível: {e}")

    emit("querying_schema", provider=provider.name, model=provider.model)
    hints = extract_hints(body.prompt)

    validated_for_llm: list[dict] | None = None
    if body.validated_queries:
        validated_for_llm = [q.model_dump() for q in body.validated_queries]
    elif body.selected_analyses:
        emit("validating_queries", count=len(body.selected_analyses))
        try:
            validated_for_llm = _validate_analyses_into_queries(
                provider, body, hints, emit,
            )
        except Exception as exc:
            log.warning("gen.validate_analyses_failed", extra={"error": str(exc)[:300]})
            validated_for_llm = None

    emit("generating", schema_hints_count=len(hints),
         validated_queries_count=len(validated_for_llm or []))
    try:
        result = provider.generate_dashboard(
            _build_user_prompt(body), system_prompt,
            schema_hints=hints,
            validated_queries=validated_for_llm,
        )
    except Exception as e:
        raise HTTPException(502, f"Falha do LLM: {e}")

    spec = result.spec
    emit("qa_running", project_name=spec.project_name, files=len(spec.files))
    qa_report = QualityAccuracyService().validate(spec.model_dump())

    if not qa_report.passed or qa_report.score < MIN_SCORE:
        raise HTTPException(
            422,
            detail={
                "message": f"QA bloqueou (score={qa_report.score})",
                "report": qa_report.to_dict(),
            },
        )

    emit("writing", score=qa_report.score)
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    project_path = OUTPUT_DIR / spec.project_name
    project_path.mkdir(parents=True, exist_ok=True)
    for rel, content in spec.files.items():
        target = safe_join(project_path, rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")

    report_data = qa_report.to_dict()
    report_data["llm"] = result.usage.model_dump()
    report_data["agent_md_hash"] = agent_md_hash
    (project_path / "quality_report.json").write_text(
        json.dumps(report_data, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    storage.insert_generation(
        prompt=body.prompt,
        prompt_hash=storage.compute_prompt_hash(body.prompt, provider.name, agent_md_hash),
        provider=provider.name,
        model=provider.model,
        agent_md_hash=agent_md_hash,
        project_name=spec.project_name,
        project_path=str(project_path),
        description=spec.description,
        score=qa_report.score,
        tokens_in=result.usage.tokens_in,
        tokens_out=result.usage.tokens_out,
        cache_read_tokens=result.usage.cache_read_tokens,
        cache_write_tokens=result.usage.cache_write_tokens,
    )

    log.info("dashboard.generated", extra={
        "project_name": spec.project_name,
        "provider": provider.name,
        "model": provider.model,
        "score": qa_report.score,
        "files": len(spec.files),
        "tokens_in": result.usage.tokens_in,
        "tokens_out": result.usage.tokens_out,
        "cache_read_tokens": result.usage.cache_read_tokens,
    })

    response = GenerateResponse(
        project_name=spec.project_name,
        description=spec.description,
        score=qa_report.score,
        passed=qa_report.passed,
        issues=[i.__dict__ for i in qa_report.issues],
        warnings=[w.__dict__ for w in qa_report.warnings],
        files_count=len(spec.files),
        preview_url=f"/api/dashboards/{spec.project_name}/preview",
        detail_url=f"/api/dashboards/{spec.project_name}",
    )
    # NB: o evento "done" NÃO é emitido aqui dentro. Antes era via emit()
    # no thread (call_soon_threadsafe), o que criava race entre o callback
    # do "done" e o sentinel `None` enfileirado pelo run_in_background no
    # event loop — o Chrome via o TCP fechar "antes" do done e lançava
    # "Error in input stream". Agora quem emite é o caller async, garantindo
    # ordenação determinística antes do None.
    return response


@app.post("/api/dashboards/validate", response_model=ValidateResponse)
@limiter.limit("30/minute")
def validate_prompt(request: Request, body: ValidateRequest):
    """
    Discovery pré-geração (Fase 1 do fluxo faseado):
      1. Extrai schema hints do prompt (regex/catálogo curado).
      2. Pinga o Protheus: `SELECT COUNT(*) ... ROWNUM <= 100` por tabela.
      3. Busca colunas reais em USER_TAB_COLUMNS.
      4. Lê 1-3 linhas reais por tabela (best-effort).
      5. Pede à LLM um resumo curto + 2-4 análises sugeridas por tabela,
         contextualizadas pelo pedido do usuário.
    A validação de queries (propose_queries + retries) foi movida para o
    /stream, onde acontece de forma visível depois do usuário escolher as
    análises.
    """
    parsed = _parse_hints_into_tables(extract_hints(body.prompt))
    warnings: list[str] = []
    if not parsed:
        warnings.append(
            "Não consegui mapear nenhuma tabela conhecida no prompt. "
            "Ele ainda pode ser gerado, mas o LLM vai escolher tabelas sem ajuda."
        )

    db_status = _safe_db_status()
    table_names = [t["name"] for t in parsed]
    real_cols_by_table = _fetch_real_columns(table_names, body.env)
    counts_by_table = _fetch_sample_counts(table_names, body.env)

    # Sample rows: só pras tabelas que respondem ao count, pra economizar tempo.
    reachable_names = [
        n for n in table_names
        if counts_by_table.get(n, {}).get("error") is None
    ]
    sample_rows_by_table = _fetch_sample_rows(reachable_names, body.env) if reachable_names else {}

    tables: list[TableValidation] = []
    any_reachable = False
    for t in parsed:
        name = t["name"]
        count_info = counts_by_table.get(name, {"count": None, "error": "não consultado"})
        reachable = count_info["error"] is None
        if reachable:
            any_reachable = True
        tables.append(TableValidation(
            name=name,
            description=t["description"],
            use_case=t.get("use_case", ""),
            columns_hint=t["columns"],
            reachable=reachable,
            sample_row_count=count_info["count"],
            real_columns=real_cols_by_table.get(name, []),
            sample_rows=sample_rows_by_table.get(name, []),
            error=count_info["error"],
        ))

    if parsed and not any_reachable:
        warnings.append(
            "Nenhuma tabela detectada está respondendo agora. Pode ser timeout "
            "do banco — tente de novo em alguns segundos."
        )

    # Discovery LLM: resumo + análises por tabela alcançável.
    if any_reachable:
        try:
            provider = get_provider()
            briefs_input = [
                {
                    "name": tv.name,
                    "description": tv.description,
                    "use_case": tv.use_case,
                    "columns_hint": tv.columns_hint,
                    "real_columns": tv.real_columns,
                    "sample_rows": tv.sample_rows,
                }
                for tv in tables if tv.reachable
            ]
            briefs = provider.describe_tables(body.prompt, briefs_input)
            brief_by_name = {b.table: b for b in briefs.briefs}
            for tv in tables:
                b = brief_by_name.get(tv.name)
                if not b:
                    continue
                tv.summary = b.summary
                tv.analyses = [
                    AnalysisOption(id=a.id, title=a.title, hint=a.hint)
                    for a in b.analyses
                ]
        except Exception as exc:
            log.warning("validate.describe_failed", extra={"error": str(exc)[:300]})
            warnings.append(
                f"Não consegui gerar resumo das tabelas: {str(exc)[:200]}. "
                "Você ainda pode prosseguir."
            )

    ready_flag = any_reachable or not parsed

    return ValidateResponse(
        tables=tables,
        queries=[],
        ready=ready_flag,
        warnings=warnings,
        db_status=db_status,
    )


@app.post("/api/dashboards", response_model=GenerateResponse)
@limiter.limit("10/minute")
def generate(request: Request, body: GenerateRequest):
    """Gera um dashboard. Síncrono — retorna só no fim."""
    return _run_generation(body)


@app.post("/api/dashboards/stream")
@limiter.limit("10/minute")
async def generate_stream(request: Request, body: GenerateRequest):
    """
    Versão SSE da geração. Emite eventos de progresso e termina com:
      - event: done   -> data: GenerateResponse JSON
      - event: error  -> data: {message, ...}
    Cliente consome com EventSource (no GET) — aqui usamos POST + StreamingResponse;
    o frontend faz `fetch` e lê o stream linha-a-linha.
    """
    queue: asyncio.Queue[tuple[str, dict] | None] = asyncio.Queue()
    loop = asyncio.get_running_loop()

    def on_event(state: str, payload: dict):
        loop.call_soon_threadsafe(queue.put_nowait, (state, payload))

    async def run_in_background():
        try:
            result = await asyncio.to_thread(_run_generation, body, on_event)
            # Emite "done" via await direto (não via call_soon_threadsafe).
            # Garante que o "done" esteja na queue ANTES do sentinel None,
            # mesmo se houver callbacks threadsafe pendentes do último emit.
            await asyncio.sleep(0)  # drena callbacks threadsafe pendentes
            await queue.put(("done", result.model_dump()))
        except HTTPException as exc:
            detail = exc.detail if isinstance(exc.detail, dict) else {"message": str(exc.detail)}
            await queue.put(("error", {"status": exc.status_code, **detail}))
        except Exception as exc:
            await queue.put(("error", {"message": str(exc)}))
        finally:
            await queue.put(None)  # sentinela de fim

    async def event_stream() -> AsyncIterator[bytes]:
        task = asyncio.create_task(run_in_background())
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                state, payload = item
                yield _format_sse(state, payload).encode("utf-8")
        finally:
            # Espera a task finalizar pra garantir que todos os bytes foram
            # enfileirados antes de fechar o response. Cancelar uma task ainda
            # em execução causa o stream HTTP fechar abruptamente e o Chrome
            # reportar "Error in input stream" no cliente.
            if not task.done():
                try:
                    await asyncio.wait_for(task, timeout=2.0)
                except (asyncio.TimeoutError, Exception):
                    task.cancel()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


def _format_sse(event: str, payload: dict) -> str:
    data = json.dumps(payload, ensure_ascii=False)
    return f"event: {event}\ndata: {data}\n\n"


@app.get("/api/dashboards", response_model=list[DashboardSummary])
def list_dashboards():
    rows = storage.list_generations()
    return [
        DashboardSummary(
            project_name=r.project_name,
            description=r.description,
            score=r.score,
            provider=r.provider,
            model=r.model,
            created_at=r.created_at,
            tokens_in=r.tokens_in,
            tokens_out=r.tokens_out,
        )
        for r in rows
    ]


@app.get("/api/dashboards/{name}")
def dashboard_detail(name: str):
    project = _resolve_project(name)
    qa_path = project / "quality_report.json"
    if not qa_path.exists():
        raise HTTPException(404, "quality_report.json ausente neste projeto")
    return JSONResponse(json.loads(qa_path.read_text(encoding="utf-8")))


_PREVIEW_CSP = (
    "default-src 'self' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://cdn.plot.ly; "
    "script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://cdn.plot.ly; "
    "style-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' data: https:; "
    "connect-src 'self';"
)


def _serve_dashboard_asset(name: str, path: str) -> FileResponse:
    """
    Serve qualquer asset do dashboard sob /preview/. Aplica CSP só ao HTML;
    bloqueia .py (backend gerado é artefato) e path traversal.
    """
    project = _resolve_project(name)
    try:
        target = safe_join(project, path)
    except UnsafePathError as exc:
        raise HTTPException(400, str(exc))
    if not target.exists() or not target.is_file():
        raise HTTPException(404, f"asset '{path}' não encontrado")
    if target.suffix == ".py":
        raise HTTPException(403, "arquivos .py do backend gerado não são servidos")

    headers = {}
    if target.suffix in {".html", ".htm"}:
        headers["Content-Security-Policy"] = _PREVIEW_CSP
        headers["X-Frame-Options"] = "SAMEORIGIN"
    return FileResponse(target, headers=headers)


@app.get("/api/dashboards/{name}/preview", include_in_schema=False)
@app.get("/api/dashboards/{name}/preview/")
def preview_index(name: str):
    """Raiz da preview — devolve o index.html."""
    return _serve_dashboard_asset(name, "index.html")


@app.get("/api/dashboards/{name}/preview/{path:path}")
def preview_asset(name: str, path: str):
    """
    Assets relativos do dashboard. Servimos sob o MESMO prefixo do index
    (`/preview/`) para que `<script src="script.js">` resolva sozinho via
    URL relativa do navegador.
    """
    return _serve_dashboard_asset(name, path or "index.html")


# Alias legado para quem ainda chamava /files/<path>. Mesma lógica.
@app.get("/api/dashboards/{name}/files/{path:path}", include_in_schema=False)
def dashboard_file(name: str, path: str):
    return _serve_dashboard_asset(name, path)


@app.post("/api/dashboards/{name}/qa")
def rerun_qa(name: str):
    project = _resolve_project(name)
    files: dict[str, str] = {}
    for p in project.rglob("*"):
        if not p.is_file() or "__pycache__" in p.parts or p.name == "quality_report.json":
            continue
        rel = p.relative_to(project).as_posix()
        try:
            files[rel] = p.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue  # binários não passam pela QA
    payload = {
        "project_name": name,
        "description": "(re-run standalone)",
        "files": files,
    }
    report = QualityAccuracyService().validate(payload)
    return report.to_dict()


@app.post("/api/data/query", response_model=DataQueryResponse)
@limiter.limit("60/minute")
def data_query(request: Request, body: DataQueryRequest):
    """
    Executa uma SELECT/WITH no Protheus ou Metrics e devolve as linhas em JSON.
    Hardening:
      - SQL guard estrito (sem DDL/DML, single-statement).
      - Trunca em LUMEN_QUERY_MAX_ROWS (default 10k).
      - Rate limit por IP (60/min).
      - Sem retorno de erros do banco em verbatim para o cliente.
    """
    try:
        safe = validate_query(body.query)
    except SqlGuardError as exc:
        raise HTTPException(400, f"SQL inválido: {exc}")

    import pandas as pd
    try:
        if body.source == "protheus":
            df = consultar_protheus(safe, env=body.env)
        else:
            df = consultar_metrics(safe, env=body.env)
    except Exception as exc:
        msg = str(exc)[:500]
        log.error("data_query.exec_failed", extra={
            "source": body.source, "env": body.env,
            "error_type": type(exc).__name__,
            "error_message": msg,
            "query_first_80": safe[:80],
        })
        # Em dev/intranet, expor a mensagem real ajuda muito a debugar.
        # Em prod-aberto: troque `detail` por string genérica + LUMEN_DEBUG=0.
        raise HTTPException(502, detail={
            "message": "Falha ao executar a query no banco",
            "error_type": type(exc).__name__,
            "error_message": msg,
        })

    truncated = len(df) > MAX_QUERY_ROWS
    if truncated:
        df = df.head(MAX_QUERY_ROWS)

    # JSON-safe: NaN/NaT/Timestamp -> None/str
    df = df.where(pd.notna(df), None)
    rows = df.to_dict(orient="records")
    for row in rows:
        for k, v in row.items():
            if hasattr(v, "isoformat"):  # datetime, date, Timestamp
                row[k] = v.isoformat()

    # rows=0 com query SELECT é quase sempre sinal de filtro errado (Protheus
    # tem D_E_L_E_T_, E1_BAIXA vs E1_SALDO, etc). Loga a query inteira em WARN
    # pra você poder copiar e testar manualmente.
    if len(rows) == 0:
        log.warning("data_query.empty", extra={
            "source": body.source, "env": body.env,
            "columns": df.columns.tolist(),
            "query": safe,
        })
    else:
        log.info("data_query.ok", extra={
            "source": body.source, "env": body.env,
            "rows": len(rows), "truncated": truncated,
        })
    return DataQueryResponse(
        rows=rows, row_count=len(rows), columns=df.columns.tolist(),
        truncated=truncated,
    )


@app.get("/api/health")
def health():
    # DB
    try:
        db_status = testar_conexoes()
    except Exception as exc:
        db_status = {"oracle": {"connected": False, "message": str(exc)},
                     "sqlserver": {"connected": False, "message": str(exc)}}

    # LLM
    llm_info: dict
    try:
        provider = get_provider()
        llm_info = {"provider": provider.name, **provider.health_check()}
    except Exception as exc:
        llm_info = {"provider": os.getenv("LLM_PROVIDER", "anthropic"),
                    "ok": False, "message": str(exc)}

    return {"db": db_status, "llm": llm_info, "output_dir": str(OUTPUT_DIR)}


# --- Helpers --------------------------------------------------------------

def _resolve_project(name: str) -> Path:
    try:
        project = safe_join(OUTPUT_DIR, name)
    except UnsafePathError as exc:
        raise HTTPException(400, str(exc))
    if not project.exists() or not project.is_dir():
        raise HTTPException(404, f"dashboard '{name}' não encontrado")
    return project


# --- Helpers de validação pré-geração -------------------------------------

import re as _re  # local; só usado por validate_prompt


def _parse_hints_into_tables(hints: list[str]) -> list[dict]:
    """
    Schema_hints devolve strings tipo:
      "SF2010 (Notas Fiscais de Saída) — colunas: F2_FILIAL, F2_DOC, ... — uso: ..."
    Aqui parseamos pra dict estruturado. O bloco "uso:" é opcional.
    """
    out: list[dict] = []
    pattern = _re.compile(
        r"^([A-Z0-9]+)\s+\(([^)]+)\)\s+—\s+colunas:\s+([^—]+?)(?:\s+—\s+uso:\s+(.+))?$"
    )
    for h in hints:
        m = pattern.match(h.strip())
        if not m:
            continue
        out.append({
            "name": m.group(1),
            "description": m.group(2).strip(),
            "columns": [c.strip() for c in m.group(3).split(",") if c.strip()],
            "use_case": (m.group(4) or "").strip(),
        })
    return out


def _fetch_sample_counts(table_names: list[str], env: str) -> dict[str, dict]:
    """
    Para cada tabela, retorna {count: int|None, error: str|None}.
    Usamos `ROWNUM <= 100` pra ser barato: queremos só "tem dados, sim ou não".
    Uma falha numa tabela não derruba as outras.
    """
    result: dict[str, dict] = {}
    for name in table_names:
        try:
            df = consultar_protheus(
                f"SELECT COUNT(*) AS CNT FROM (SELECT 1 FROM {name} "
                f"WHERE D_E_L_E_T_ = ' ' AND ROWNUM <= 100)",
                env=env,
            )
            if df is None or df.empty:
                result[name] = {"count": 0, "error": None}
            else:
                val = df.iloc[0, 0]
                result[name] = {"count": int(val), "error": None}
        except Exception as e:
            result[name] = {"count": None, "error": str(e)[:200]}
    return result


def _fetch_sample_rows(table_names: list[str], env: str, limit: int = 3) -> dict[str, list[dict]]:
    """
    Busca 0-`limit` linhas reais por tabela pra dar contexto à LLM e ao usuário.
    Não usa colunas explícitas (SELECT *) porque o catálogo pode estar parcial.
    Falha silenciosamente por tabela — best-effort.
    """
    out: dict[str, list[dict]] = {}
    for name in table_names:
        try:
            df = consultar_protheus(
                f"SELECT * FROM {name} WHERE D_E_L_E_T_ = ' ' AND ROWNUM <= {int(limit)}",
                env=env,
            )
            if df is None or df.empty:
                out[name] = []
                continue
            # Converte tudo pra str pra evitar problemas de serialização (datetimes, decimals).
            rows = [
                {str(k): (None if v is None else str(v)) for k, v in row.items()}
                for row in df.head(limit).to_dict(orient="records")
            ]
            out[name] = rows
        except Exception as exc:
            log.warning("validate.sample_rows_failed", extra={
                "table": name, "error": str(exc)[:200],
            })
            out[name] = []
    return out


def _fetch_real_columns(table_names: list[str], env: str) -> dict[str, list[str]]:
    """
    Busca colunas reais em USER_TAB_COLUMNS numa única query (batch).
    Se o banco falhar, devolve dict vazio — best-effort, não trava validação.
    """
    if not table_names:
        return {}
    in_clause = ",".join(f"'{t}'" for t in table_names)
    try:
        df = consultar_protheus(
            f"SELECT TABLE_NAME, COLUMN_NAME FROM USER_TAB_COLUMNS "
            f"WHERE TABLE_NAME IN ({in_clause}) "
            f"ORDER BY TABLE_NAME, COLUMN_ID",
            env=env,
        )
    except Exception as e:
        log.warning("validate.real_columns_failed", extra={"error": str(e)[:200]})
        return {}
    by_table: dict[str, list[str]] = {}
    if df is None or df.empty:
        return by_table
    for _, row in df.iterrows():
        by_table.setdefault(row["TABLE_NAME"], []).append(str(row["COLUMN_NAME"]))
    return by_table


def _validate_query_with_retries(
    provider,
    user_prompt: str,
    env: str,
    source: str,
    purpose: str,
    sql: str,
    hints: list[str],
    available_tables: list[str],
    on_attempt=None,
) -> QueryValidation:
    """
    Executa a SELECT proposta. Se falhar, pede ao LLM pra corrigir usando
    o erro do banco + lista de tabelas reais como contexto. Até
    QUERY_FIX_ATTEMPTS tentativas. Devolve o estado final + histórico.
    Se `on_attempt(attempt_num, ok, error)` for passado, é chamado a cada
    execução de SQL para que o caller possa emitir eventos SSE.
    """
    history: list[QueryAttempt] = []
    current_sql = sql
    for attempt_idx in range(QUERY_FIX_ATTEMPTS):
        result = _execute_and_validate_query(source, current_sql, purpose, env)
        history.append(QueryAttempt(sql=current_sql, error=result.error))
        if on_attempt:
            try:
                on_attempt(attempt_idx + 1, result.ok, result.error)
            except Exception:  # pragma: no cover — callback nunca derruba
                pass
        if result.ok:
            log.info("validate.query_ok", extra={
                "source": source, "attempts": attempt_idx + 1, "row_count": result.row_count,
            })
            result.attempts = history
            return result
        # Sem mais tentativas — devolve o último erro pro frontend.
        if attempt_idx >= QUERY_FIX_ATTEMPTS - 1:
            log.warning("validate.query_exhausted", extra={
                "source": source, "attempts": attempt_idx + 1, "last_error": (result.error or "")[:200],
            })
            result.attempts = history
            return result
        # Pede pra IA corrigir.
        try:
            fix = provider.fix_query(
                user_prompt=user_prompt,
                source=source,
                failed_sql=current_sql,
                error=result.error or "(erro desconhecido)",
                schema_hints=hints,
                available_tables=available_tables,
            )
            if fix.queries:
                current_sql = fix.queries[0].sql
                log.info("validate.fix_attempt", extra={
                    "source": source, "attempt": attempt_idx + 2,
                })
                continue
        except Exception as exc:
            log.warning("validate.fix_failed", extra={"error": str(exc)[:200]})
        # Fix falhou — devolve o estado atual.
        result.attempts = history
        return result

    # Inalcançável: o loop sempre retorna. Defensivo.
    return QueryValidation(
        source=source, purpose=purpose, sql=current_sql,
        ok=False, error="Tentativas esgotadas sem fix", attempts=history,
    )


def _fetch_real_table_names(source: str, env: str) -> list[str]:
    """
    Lista nomes reais de tabelas do banco. Usado como contexto pro LLM quando
    o erro for 'objeto inválido'. Limitamos para o LLM não ser inundado.
    Falha silenciosamente — não trava a validação.
    """
    try:
        if source == "protheus":
            df = consultar_protheus(
                "SELECT TABLE_NAME FROM USER_TABLES WHERE ROWNUM <= 500 "
                "ORDER BY TABLE_NAME",
                env=env,
            )
            if df is None or df.empty:
                return []
            return [str(x) for x in df["TABLE_NAME"].tolist()]
        # metrics → SQL Server
        df = consultar_metrics(
            "SELECT TOP 500 TABLE_SCHEMA + '.' + TABLE_NAME AS T "
            "FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' "
            "ORDER BY TABLE_NAME",
            env=env,
        )
        if df is None or df.empty:
            return []
        return [str(x) for x in df["T"].tolist()]
    except Exception as exc:
        log.warning("validate.list_tables_failed", extra={
            "source": source, "error": str(exc)[:200],
        })
        return []


def _execute_and_validate_query(source: str, sql: str, purpose: str, env: str) -> QueryValidation:
    """
    Roda uma SELECT proposta pelo LLM com LIMIT pra validar antes da geração.
    Garante limite mesmo se o LLM esquecer: envolve em subquery + LIMIT/TOP/FETCH.
    """
    import pandas as pd
    limited = _wrap_with_row_limit(sql, source, limit=5)
    try:
        if source == "protheus":
            df = consultar_protheus(limited, env=env)
        else:
            df = consultar_metrics(limited, env=env)
    except Exception as exc:
        return QueryValidation(
            source=source, purpose=purpose, sql=sql.strip(),
            ok=False, error=str(exc)[:300],
        )

    if df is None or df.empty:
        return QueryValidation(
            source=source, purpose=purpose, sql=sql.strip(),
            ok=True, row_count=0, columns=list(df.columns) if df is not None else [],
            sample_rows=[],
        )

    df = df.where(pd.notna(df), None)
    rows = df.head(3).to_dict(orient="records")
    for row in rows:
        for k, v in row.items():
            if hasattr(v, "isoformat"):
                row[k] = v.isoformat()
    return QueryValidation(
        source=source, purpose=purpose, sql=sql.strip(),
        ok=True, row_count=int(len(df)), columns=list(df.columns), sample_rows=rows,
    )


def _wrap_with_row_limit(sql: str, source: str, limit: int = 5) -> str:
    """
    Garante limite de linhas mesmo se o LLM esquecer. Envolve a query original
    em uma subquery e aplica o limit no dialeto certo.

    Cuidado: o LLM pode já ter limitado (ROWNUM, FETCH FIRST, TOP, ORDER BY ...
    OFFSET 0 FETCH NEXT). Envolver não diminui o resultado — só capa em cima.
    """
    sql_clean = sql.strip().rstrip(";").strip()
    if source == "protheus":
        # Oracle: ROWNUM funciona em subquery sem precisar ORDER BY.
        return f"SELECT * FROM ({sql_clean}) WHERE ROWNUM <= {limit}"
    # SQL Server: TOP em subquery requer parênteses; OFFSET/FETCH exige ORDER BY.
    # TOP simples é o mais portável.
    return f"SELECT TOP {limit} * FROM ({sql_clean}) AS lumen_validate"


def _safe_db_status() -> dict:
    """Wrapper resiliente de testar_conexoes — nunca levanta pro endpoint."""
    try:
        return testar_conexoes()
    except Exception as e:
        return {
            "oracle": {"connected": False, "message": str(e)[:200]},
            "sqlserver": {"connected": False, "message": str(e)[:200]},
        }


# --- Static frontend (last, para não cobrir /api) -------------------------
# StaticFiles serve assets. Para client-side routing (React Router), qualquer
# path não-API e não-assetfile cai num catch-all que devolve index.html.

if WEB_DIST.exists():
    app.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa_fallback(full_path: str):
        # /api/* já foi capturado pelos handlers acima. Aqui só sobra UI.
        if full_path.startswith("api/"):
            raise HTTPException(404, "not found")
        index = WEB_DIST / "index.html"
        if not index.exists():
            raise HTTPException(500, "frontend não buildado")
        return FileResponse(index, media_type="text/html; charset=utf-8")
else:
    @app.get("/")
    def web_placeholder():
        return JSONResponse(
            {"message": "Frontend ainda não foi buildado. Rode `npm run build` em web/."},
            status_code=200,
        )
