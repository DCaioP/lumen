"""
Fixtures globais dos testes da Lumen.

A fixture `golden_payload` lê o dashboard real `output/dashboard-pedidos-notas/`
e devolve no mesmo formato que o LLM deveria produzir
(DashboardSpec: project_name, description, files). É o "golden file" usado
para travar o comportamento atual da QA Service antes de a Etapa 3 trocar
o `LLMClient` mockado por um provider real.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]


def _read_project_as_payload(project_dir: Path) -> dict:
    files: dict[str, str] = {}
    for root, _, fnames in os.walk(project_dir):
        if "__pycache__" in root:
            continue
        for fn in fnames:
            if fn == "quality_report.json":
                continue
            full = Path(root) / fn
            rel = full.relative_to(project_dir).as_posix()
            files[rel] = full.read_text(encoding="utf-8")
    return {
        "project_name": project_dir.name,
        "description": "Relatório Protheus de pedidos x notas (golden)",
        "files": files,
    }


@pytest.fixture
def golden_payload() -> dict:
    """Payload de um dashboard real, esperado para score 100 na QA."""
    return _read_project_as_payload(REPO_ROOT / "output" / "dashboard-pedidos-notas")


@pytest.fixture
def minimal_valid_payload() -> dict:
    """
    Payload mínimo aceitável pela QA: index.html com canvas + grid + KPI typography,
    sem backend Python. Útil como base para mutar em testes negativos.
    """
    html = (
        "<!DOCTYPE html><html><head>"
        "<script src='https://cdn.tailwindcss.com'></script>"
        "<script src='https://cdn.jsdelivr.net/npm/chart.js'></script>"
        "</head><body>"
        "<div class='grid grid-cols-3'>"
        "<div class='text-3xl font-bold'>R$ 100</div>"
        "</div>"
        "<canvas id='c'></canvas>"
        "</body></html>"
    )
    return {
        "project_name": "dashboard-minimo",
        "description": "Dashboard mínimo para testes",
        "files": {"index.html": html, "script.js": "console.log('ok');"},
    }
