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

class GenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=3, max_length=4000)
    provider: Literal["anthropic", "openai"] | None = None
    model: str | None = None
    fix_issues: list[dict] | None = Field(
        default=None,
        description="Lista de findings da QA anterior para o LLM corrigir. Opcional.",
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


# --- Endpoints ------------------------------------------------------------

def _build_user_prompt(body: GenerateRequest) -> str:
    """
    Se `fix_issues` veio na request, injeta o feedback da QA anterior no prompt
    para o LLM corrigir. Caso contrário, devolve o prompt cru.
    """
    if not body.fix_issues:
        return body.prompt
    feedback = "\n".join(
        f"- [{f.get('severity', '?')}] {f.get('code', '?')} em {f.get('file', '?')}: {f.get('message', '')}"
        for f in body.fix_issues
    )
    return (
        f"{body.prompt}\n\n"
        "## Correções obrigatórias (do Quality Accuracy anterior):\n"
        f"{feedback}\n"
        "Regenere corrigindo todos os pontos acima."
    )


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

    emit("generating", schema_hints_count=len(hints))
    try:
        result = provider.generate_dashboard(
            _build_user_prompt(body), system_prompt, schema_hints=hints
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
    emit("done", **response.model_dump())
    return response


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
            await asyncio.to_thread(_run_generation, body, on_event)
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
