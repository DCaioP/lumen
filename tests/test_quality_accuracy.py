"""
Testes do QualityAccuracyService.

Cobertura mínima exigida pelo plano (9 cenários):

Cenários congelando o comportamento atual (validado manualmente na Etapa 0):
  T1. Dashboard real -> score 100, passed
  T2. Payload malformado (falta 'description' e 'files' é string) -> erros
  T3. Path traversal em 'files' -> erro path.traversal
  T4. Fetch para endpoint inexistente no backend -> erro cross.endpoint_missing
  T5. SQL DROP TABLE embutido em string Python -> erro sql.dangerous
  T6. Sintaxe Python inválida -> erro py.syntax_error

Cenários novos cobrindo regras laterais:
  T7. index.html sem <canvas> -> aviso dashboard.no_canvas
  T8. Backend Python sem consultar_protheus/consultar_metrics -> aviso rules.no_db_function
  T9. project_name fora do kebab-case -> aviso structure.project_name_format
"""

from __future__ import annotations

import pytest

from services.quality_accuracy import QualityAccuracyService


@pytest.fixture
def qa() -> QualityAccuracyService:
    return QualityAccuracyService()


# T1 -----------------------------------------------------------------------

def test_golden_payload_scores_100(qa, golden_payload):
    report = qa.validate(golden_payload)
    assert report.passed, f"Esperado passed=True. Erros: {[i.code for i in report.issues]}"
    assert report.score == 100, f"Score deve ser 100, ficou {report.score}"
    assert report.warnings == []


# T2 -----------------------------------------------------------------------

def test_payload_malformado(qa):
    bad = {"project_name": "x", "files": "isso-nao-eh-um-dict"}
    report = qa.validate(bad)
    codes = {i.code for i in report.issues}
    assert "structure.missing_key" in codes
    assert "structure.files_type" in codes
    assert not report.passed


# T3 -----------------------------------------------------------------------

def test_path_traversal_bloqueado(qa):
    payload = {
        "project_name": "evil",
        "description": "x",
        "files": {"../../etc/passwd": "haha"},
    }
    report = qa.validate(payload)
    codes = {i.code for i in report.issues}
    assert "path.traversal" in codes
    assert not report.passed


# T4 -----------------------------------------------------------------------

def test_fetch_endpoint_mismatch(qa, minimal_valid_payload):
    payload = dict(minimal_valid_payload)
    payload["files"] = dict(payload["files"])
    payload["files"]["script.js"] = 'fetch("http://localhost:8000/api/vendas")'
    payload["files"]["backend/main.py"] = (
        "from fastapi import FastAPI\n"
        "app = FastAPI()\n"
        "@app.get('/api/outra-coisa')\n"
        "def x():\n"
        "    return {}\n"
    )
    report = qa.validate(payload)
    codes = {i.code for i in report.issues}
    assert "cross.endpoint_missing" in codes


# T5 -----------------------------------------------------------------------

def test_sql_destrutivo_bloqueado(qa, minimal_valid_payload):
    payload = dict(minimal_valid_payload)
    payload["files"] = dict(payload["files"])
    payload["files"]["backend/main.py"] = (
        "from fastapi import FastAPI\n"
        "from services.database import consultar_protheus\n"
        "app = FastAPI()\n"
        "@app.get('/api/x')\n"
        "def x():\n"
        "    q = 'DROP TABLE SC7010'\n"
        "    return consultar_protheus(q).to_dict()\n"
    )
    report = qa.validate(payload)
    codes = {i.code for i in report.issues}
    assert "sql.dangerous" in codes


# T6 -----------------------------------------------------------------------

def test_python_syntax_error(qa, minimal_valid_payload):
    payload = dict(minimal_valid_payload)
    payload["files"] = dict(payload["files"])
    payload["files"]["backend/main.py"] = "def x(:\n  return 1\n"
    report = qa.validate(payload)
    codes = {i.code for i in report.issues}
    assert "py.syntax_error" in codes


# T7 -----------------------------------------------------------------------

def test_html_sem_canvas_emite_warning(qa):
    payload = {
        "project_name": "sem-grafico",
        "description": "x",
        "files": {
            "index.html": (
                "<!DOCTYPE html><html><head>"
                "<script src='https://cdn.tailwindcss.com'></script>"
                "<script src='https://cdn.jsdelivr.net/npm/chart.js'></script>"
                "</head><body>"
                "<div class='grid'><span class='text-3xl font-bold'>X</span></div>"
                "</body></html>"
            )
        },
    }
    report = qa.validate(payload)
    codes = {w.code for w in report.warnings}
    assert "dashboard.no_canvas" in codes
    # Não-fatal: dashboard sem gráfico ainda é gravável
    assert report.passed


# T8 -----------------------------------------------------------------------

def test_backend_sem_consultar_emite_warning(qa, minimal_valid_payload):
    payload = dict(minimal_valid_payload)
    payload["files"] = dict(payload["files"])
    payload["files"]["backend/main.py"] = (
        "from fastapi import FastAPI\n"
        "app = FastAPI()\n"
        "@app.get('/api/x')\n"
        "def x():\n"
        "    return {'dados': [1, 2, 3]}\n"
    )
    # Frontend precisa consumir o endpoint pra não estourar cross.endpoint_unused
    payload["files"]["script.js"] = 'fetch("/api/x")'
    report = qa.validate(payload)
    codes = {w.code for w in report.warnings}
    assert "rules.no_db_function" in codes


# T9 -----------------------------------------------------------------------

def test_project_name_fora_kebab_case(qa, minimal_valid_payload):
    payload = dict(minimal_valid_payload)
    payload["project_name"] = "Dashboard_De_Vendas"  # snake_case + maiúscula
    report = qa.validate(payload)
    codes = {w.code for w in report.warnings}
    assert "structure.project_name_format" in codes
