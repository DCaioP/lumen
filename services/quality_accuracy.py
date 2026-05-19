"""
Quality Accuracy - Serviço de validação dos dashboards gerados pelo Lumen.

Recebe o payload `project_data` produzido pelo LLM (mesmo formato esperado pelo
`LumenEngine.create_project`) e roda uma bateria de verificações estruturais e
sintáticas ANTES de gravar arquivos no disco. Retorna um QualityReport com:

  - issues   : problemas que quebram a geração (score reduzido fortemente)
  - warnings : pontos de atenção que não impedem rodar (score reduzido leve)
  - checks   : lista de verificações executadas (passou/falhou)
  - score    : nota final 0-100

O objetivo NÃO é refazer o trabalho do LLM, e sim travar o pipeline quando o
output viola contratos básicos do Lumen (JSON malformado, paths inseguros, SQL
inválido, fetch apontando para endpoint inexistente, etc).
"""

from __future__ import annotations

import ast
import json
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import PurePosixPath
from typing import Any


# Severidades --------------------------------------------------------------

SEVERITY_WEIGHTS = {
    "error": 20,    # cada erro derruba 20 pontos
    "warning": 5,   # cada warning derruba 5 pontos
}

# Tabelas de extensão -> validador
_HTML_EXT = {".html", ".htm"}
_JS_EXT = {".js", ".mjs"}
_PY_EXT = {".py"}
_CSS_EXT = {".css"}


@dataclass
class Finding:
    file: str
    severity: str          # "error" | "warning"
    code: str              # identificador curto (ex: "html.no_canvas")
    message: str


@dataclass
class QualityReport:
    project_name: str
    score: int = 100
    issues: list[Finding] = field(default_factory=list)
    warnings: list[Finding] = field(default_factory=list)
    checks_run: list[str] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return len(self.issues) == 0

    def add(self, finding: Finding) -> None:
        bucket = self.issues if finding.severity == "error" else self.warnings
        bucket.append(finding)
        self.score = max(0, self.score - SEVERITY_WEIGHTS.get(finding.severity, 0))

    def to_dict(self) -> dict[str, Any]:
        return {
            "project_name": self.project_name,
            "score": self.score,
            "passed": self.passed,
            "issues": [f.__dict__ for f in self.issues],
            "warnings": [f.__dict__ for f in self.warnings],
            "checks_run": self.checks_run,
        }

    def pretty(self) -> str:
        lines = [
            f"=== Quality Accuracy: {self.project_name} ===",
            f"Score: {self.score}/100   Status: {'OK' if self.passed else 'BLOQUEADO'}",
            f"Checks executados: {len(self.checks_run)}",
        ]
        if self.issues:
            lines.append("\n--- Erros ---")
            for f in self.issues:
                lines.append(f"  [X] {f.file} :: {f.code} -> {f.message}")
        if self.warnings:
            lines.append("\n--- Avisos ---")
            for f in self.warnings:
                lines.append(f"  [!] {f.file} :: {f.code} -> {f.message}")
        if not self.issues and not self.warnings:
            lines.append("\nNenhum problema detectado.")
        return "\n".join(lines)


# Validador principal ------------------------------------------------------

class QualityAccuracyService:
    """
    Orquestrador dos validadores. Uso típico:

        report = QualityAccuracyService().validate(project_data)
        if not report.passed:
            raise RuntimeError(report.pretty())
    """

    def validate(self, project_data: dict[str, Any]) -> QualityReport:
        name = project_data.get("project_name") or "<sem-nome>"
        report = QualityReport(project_name=name)

        self._check_structure(project_data, report)
        if report.issues:
            # Sem `files` válido nao da pra seguir nas validações por arquivo.
            return report

        files: dict[str, str] = project_data.get("files", {})

        for path, content in files.items():
            self._check_path_safety(path, report)
            self._dispatch_per_file(path, content, report)

        self._check_endpoint_consistency(files, report)
        self._check_dashboard_completeness(files, report)
        self._check_db_integration_rule(files, report)
        return report

    # --- structural ------------------------------------------------------

    def _check_structure(self, data: dict[str, Any], report: QualityReport) -> None:
        report.checks_run.append("structure.schema")
        required = ("project_name", "description", "files")
        for key in required:
            if key not in data:
                report.add(Finding("<payload>", "error", "structure.missing_key",
                                   f"campo obrigatório ausente: '{key}'"))
        files = data.get("files")
        if files is None:
            return
        if not isinstance(files, dict):
            report.add(Finding("<payload>", "error", "structure.files_type",
                               "'files' deve ser um objeto {path: conteudo}"))
            return
        if not files:
            report.add(Finding("<payload>", "error", "structure.files_empty",
                               "nenhum arquivo foi gerado"))
        for path, content in files.items():
            if not isinstance(path, str) or not path.strip():
                report.add(Finding(str(path), "error", "structure.bad_path",
                                   "caminho de arquivo vazio ou não-string"))
            if not isinstance(content, str):
                report.add(Finding(path, "error", "structure.bad_content",
                                   "conteúdo do arquivo deve ser string"))

        name = data.get("project_name", "")
        if isinstance(name, str) and not re.fullmatch(r"[a-z0-9][a-z0-9\-]{1,63}", name):
            report.add(Finding("<payload>", "warning", "structure.project_name_format",
                               "project_name fora do padrão kebab-case minúsculo"))

    def _check_path_safety(self, path: str, report: QualityReport) -> None:
        report.checks_run.append(f"path.safety::{path}")
        try:
            p = PurePosixPath(path)
        except Exception:
            report.add(Finding(path, "error", "path.invalid", "caminho inválido"))
            return
        if p.is_absolute():
            report.add(Finding(path, "error", "path.absolute",
                               "caminho absoluto não é permitido"))
        if any(part == ".." for part in p.parts):
            report.add(Finding(path, "error", "path.traversal",
                               "caminho com '..' (path traversal) bloqueado"))

    # --- per-file dispatchers -------------------------------------------

    def _dispatch_per_file(self, path: str, content: str, report: QualityReport) -> None:
        suffix = PurePosixPath(path).suffix.lower()
        if suffix in _HTML_EXT:
            self._check_html(path, content, report)
        elif suffix in _JS_EXT:
            self._check_js(path, content, report)
        elif suffix in _PY_EXT:
            self._check_python(path, content, report)
        elif suffix in _CSS_EXT:
            self._check_css(path, content, report)

    def _check_html(self, path: str, content: str, report: QualityReport) -> None:
        report.checks_run.append(f"html.parse::{path}")
        parser = _CountingHTMLParser()
        try:
            parser.feed(content)
            parser.close()
        except Exception as exc:
            report.add(Finding(path, "error", "html.parse_error",
                               f"HTML não parseável: {exc}"))
            return

        if parser.unclosed:
            report.add(Finding(path, "warning", "html.unclosed_tags",
                               f"tags possivelmente não fechadas: {', '.join(parser.unclosed)}"))

        is_root_index = path.endswith("index.html") and "/" not in path.lstrip("./")
        if is_root_index:
            if "<!DOCTYPE" not in content.upper():
                report.add(Finding(path, "warning", "html.no_doctype",
                                   "index.html sem <!DOCTYPE html>"))
            if "cdn.tailwindcss.com" not in content:
                report.add(Finding(path, "warning", "html.no_tailwind",
                                   "Tailwind CDN ausente — exigido pelo agent.md"))
            if "chart.js" not in content.lower() and "plotly" not in content.lower():
                report.add(Finding(path, "warning", "html.no_chart_lib",
                                   "Nenhuma lib de gráfico (Chart.js/Plotly) detectada"))

    def _check_js(self, path: str, content: str, report: QualityReport) -> None:
        report.checks_run.append(f"js.basic::{path}")
        # Sem parser JS no stdlib — fazemos um sanity check via balanceamento.
        if not _balanced(content, "{}") or not _balanced(content, "[]") or not _balanced(content, "()"):
            report.add(Finding(path, "error", "js.unbalanced",
                               "chaves/colchetes/parênteses desbalanceados"))
        if re.search(r"console\.log\(['\"`]TODO", content, re.IGNORECASE):
            report.add(Finding(path, "warning", "js.todo_log",
                               "código contém TODO em console.log"))

    def _check_python(self, path: str, content: str, report: QualityReport) -> None:
        report.checks_run.append(f"py.syntax::{path}")
        try:
            tree = ast.parse(content)
        except SyntaxError as exc:
            report.add(Finding(path, "error", "py.syntax_error",
                               f"erro de sintaxe na linha {exc.lineno}: {exc.msg}"))
            return

        # Coleta endpoints declarados para checar consistência com o frontend.
        endpoints = _collect_fastapi_endpoints(tree)
        if endpoints:
            report.checks_run.append(f"py.endpoints::{path}::{len(endpoints)}")
            # Anexa no relatório via atributo dinâmico — usado em _check_endpoint_consistency
            report.__dict__.setdefault("_endpoints", {}).setdefault(path, []).extend(endpoints)

        # Detecta SQL embutido e valida grosseiramente.
        for sql in _extract_sql_literals(tree):
            self._check_sql(path, sql, report)

    def _check_css(self, path: str, content: str, report: QualityReport) -> None:
        report.checks_run.append(f"css.basic::{path}")
        if not _balanced(content, "{}"):
            report.add(Finding(path, "warning", "css.unbalanced",
                               "blocos CSS aparentemente desbalanceados"))

    # --- SQL -------------------------------------------------------------

    _SQL_DANGEROUS = re.compile(
        r"\b(DROP\s+TABLE|TRUNCATE\s+TABLE|DELETE\s+FROM\s+\w+\s*;?\s*$)",
        re.IGNORECASE,
    )

    def _check_sql(self, path: str, sql: str, report: QualityReport) -> None:
        report.checks_run.append(f"sql.basic::{path}")
        stripped = sql.strip()
        if not stripped:
            return
        head = stripped.split(None, 1)[0].upper()
        if head not in {"SELECT", "WITH"}:
            report.add(Finding(path, "warning", "sql.not_readonly",
                               f"query não-SELECT detectada (comeca com {head}) — dashboards Lumen devem ser read-only"))
        if self._SQL_DANGEROUS.search(stripped):
            report.add(Finding(path, "error", "sql.dangerous",
                               "DDL/DML destrutivo detectado em string SQL"))
        # parênteses simétricos
        if not _balanced(stripped, "()"):
            report.add(Finding(path, "error", "sql.unbalanced_parens",
                               "parênteses desbalanceados na query"))

    # --- cross-file ------------------------------------------------------

    _FETCH_URL_RE = re.compile(
        r"""fetch\(\s*["'`](?P<url>[^"'`]+)["'`]"""
    )
    _APIURL_RE = re.compile(
        r"""apiUrl\s*=\s*["'`](?P<url>[^"'`]+)["'`]"""
    )

    # Endpoints servidos pela própria Lumen — dashboards podem chamar
    # diretamente sem precisar declarar um backend.
    _LUMEN_OWNED_PREFIXES = ("/api/data/",)

    def _check_endpoint_consistency(self, files: dict[str, str], report: QualityReport) -> None:
        report.checks_run.append("cross.endpoint_consistency")

        # Endpoints declarados em qualquer .py do payload
        declared: set[str] = set()
        for path, content in files.items():
            if PurePosixPath(path).suffix == ".py":
                try:
                    tree = ast.parse(content)
                    declared.update(_collect_fastapi_endpoints(tree))
                except SyntaxError:
                    continue

        # Endpoints consumidos pelo frontend
        consumed_all: set[str] = set()
        for path, content in files.items():
            if PurePosixPath(path).suffix in _JS_EXT or PurePosixPath(path).suffix in _HTML_EXT:
                for match in self._FETCH_URL_RE.finditer(content):
                    consumed_all.add(_normalize_url_path(match.group("url")))
                for match in self._APIURL_RE.finditer(content):
                    consumed_all.add(_normalize_url_path(match.group("url")))

        # /api/data/* é da Lumen — não precisa ser declarado em nenhum backend.
        consumed = {
            u for u in consumed_all
            if not any(u.startswith(p) for p in self._LUMEN_OWNED_PREFIXES)
        }

        if consumed and not declared:
            report.add(Finding("<frontend>", "error", "cross.no_backend",
                               f"frontend consome {sorted(consumed)} mas nenhum backend declara endpoints"))
            return

        missing = sorted(u for u in consumed if u and u not in declared)
        if missing:
            report.add(Finding("<frontend>", "error", "cross.endpoint_missing",
                               f"endpoints consumidos pelo frontend não existem no backend: {missing}"))

        unused = sorted(declared - consumed)
        if declared and consumed and unused:
            report.add(Finding("<backend>", "warning", "cross.endpoint_unused",
                               f"endpoints declarados sem consumidor no frontend: {unused}"))

    def _check_dashboard_completeness(self, files: dict[str, str], report: QualityReport) -> None:
        report.checks_run.append("dashboard.completeness")
        if "index.html" not in files:
            report.add(Finding("<project>", "error", "dashboard.no_index",
                               "index.html é obrigatório em um dashboard Lumen"))
            return
        html = files["index.html"]
        has_canvas = "<canvas" in html.lower()
        # KPIs podem estar no HTML estático OU renderizados via JS. Procura nos dois.
        haystack = html + "\n" + "\n".join(c for p, c in files.items() if p.endswith(".js"))
        has_grid = "grid" in haystack.lower()
        has_kpi_typography = re.search(r"text-(2xl|3xl|4xl)", haystack) and re.search(
            r"font-(bold|semibold)", haystack
        )
        if not has_canvas:
            report.add(Finding("index.html", "warning", "dashboard.no_canvas",
                               "nenhum <canvas> detectado — dashboards Lumen costumam ter ao menos 1 gráfico"))
        if not (has_grid and has_kpi_typography):
            report.add(Finding("index.html", "warning", "dashboard.no_kpi_layout",
                               "layout de KPI cards (grid + texto destaque) não detectado"))

    def _check_db_integration_rule(self, files: dict[str, str], report: QualityReport) -> None:
        """
        Dashboards Lumen devem obter dados via:
          - padrão atual: frontend faz fetch em /api/data/query (recomendado), OU
          - padrão legado: backend Python usa consultar_protheus/consultar_metrics.

        Se nenhum dos dois aparece, é aviso (talvez seja um dashboard estático
        sem necessidade de banco — não bloqueia).
        """
        report.checks_run.append("rules.db_integration")

        py_files = [(p, c) for p, c in files.items() if PurePosixPath(p).suffix == ".py"]
        py_joined = "\n".join(c for _, c in py_files)
        py_uses_db = bool(re.search(r"\b(consultar_protheus|consultar_metrics)\b", py_joined))

        front_joined = "\n".join(
            c for p, c in files.items()
            if PurePosixPath(p).suffix in _JS_EXT or PurePosixPath(p).suffix in _HTML_EXT
        )
        front_uses_lumen_data = "/api/data/query" in front_joined

        if py_files and not py_uses_db and not front_uses_lumen_data:
            report.add(Finding("<backend>", "warning", "rules.no_db_function",
                               "backend Python não usa consultar_protheus/consultar_metrics "
                               "e o frontend não consome /api/data/query"))
        elif not py_files and not front_uses_lumen_data:
            report.add(Finding("<frontend>", "warning", "rules.no_data_source",
                               "dashboard não tem backend e não chama /api/data/query — "
                               "se for um dashboard dinâmico, use fetch('/api/data/query', ...)"))


# Helpers ------------------------------------------------------------------

class _CountingHTMLParser(HTMLParser):
    VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input",
                 "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._stack: list[str] = []
        self.unclosed: list[str] = []

    def handle_starttag(self, tag: str, attrs):
        if tag not in self.VOID_TAGS:
            self._stack.append(tag)

    def handle_endtag(self, tag: str):
        if tag in self._stack:
            # Fecha tudo até a tag correspondente
            while self._stack and self._stack[-1] != tag:
                self.unclosed.append(self._stack.pop())
            if self._stack:
                self._stack.pop()

    def close(self):
        super().close()
        self.unclosed.extend(reversed(self._stack))


def _balanced(text: str, pair: str) -> bool:
    """Conta pares ignorando ocorrências dentro de strings (aspas simples/duplas/template)."""
    opener, closer = pair[0], pair[1]
    depth = 0
    i, n = 0, len(text)
    in_str: str | None = None
    while i < n:
        ch = text[i]
        if in_str:
            if ch == "\\":
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        if ch in ("'", '"', "`"):
            in_str = ch
        elif ch == opener:
            depth += 1
        elif ch == closer:
            depth -= 1
            if depth < 0:
                return False
        i += 1
    return depth == 0


def _collect_fastapi_endpoints(tree: ast.AST) -> list[str]:
    """Extrai paths declarados via @app.get/post/put/delete/patch('/algum/path')."""
    endpoints: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for deco in node.decorator_list:
            if not isinstance(deco, ast.Call):
                continue
            func = deco.func
            attr = None
            if isinstance(func, ast.Attribute):
                attr = func.attr
            if attr not in {"get", "post", "put", "delete", "patch"}:
                continue
            if not deco.args:
                continue
            first = deco.args[0]
            if isinstance(first, ast.Constant) and isinstance(first.value, str):
                endpoints.append(_normalize_url_path(first.value))
    return endpoints


def _extract_sql_literals(tree: ast.AST) -> list[str]:
    """Retorna strings que parecem ser SQL (heurística: começam com SELECT/WITH/INSERT/UPDATE)."""
    out: list[str] = []
    sql_head = re.compile(r"^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|MERGE|ALTER|CREATE|DROP|TRUNCATE)\b",
                          re.IGNORECASE)
    for node in ast.walk(tree):
        value: str | None = None
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            value = node.value
        elif isinstance(node, ast.JoinedStr):
            # f-strings — junta as partes constantes (suficiente para validação grosseira)
            parts = []
            for v in node.values:
                if isinstance(v, ast.Constant) and isinstance(v.value, str):
                    parts.append(v.value)
                else:
                    parts.append(" ? ")
            value = "".join(parts)
        if value and sql_head.match(value):
            out.append(value)
    return out


def _normalize_url_path(url: str) -> str:
    """Reduz URLs absolutas a path para comparar com endpoints FastAPI."""
    u = url.strip()
    m = re.match(r"^[a-zA-Z]+://[^/]+(/.*)$", u)
    if m:
        u = m.group(1)
    # corta query string
    u = u.split("?", 1)[0]
    if not u.startswith("/"):
        u = "/" + u
    return u.rstrip("/") or "/"


# CLI ---------------------------------------------------------------------

def _cli() -> None:
    import argparse, sys
    parser = argparse.ArgumentParser(
        description="Roda o Quality Accuracy contra um payload JSON do Lumen."
    )
    parser.add_argument("payload", help="Caminho para um JSON com {project_name, description, files}")
    parser.add_argument("--json", action="store_true", help="Saída em JSON ao invés de texto")
    args = parser.parse_args()

    with open(args.payload, "r", encoding="utf-8") as fh:
        data = json.load(fh)

    report = QualityAccuracyService().validate(data)
    if args.json:
        print(json.dumps(report.to_dict(), ensure_ascii=False, indent=2))
    else:
        print(report.pretty())
    sys.exit(0 if report.passed else 1)


if __name__ == "__main__":
    _cli()
