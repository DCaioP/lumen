"""
Lumen CLI - Gerador de Dashboards AI.

Uso:
    uv run python main.py "Quero um dashboard de vendas mensais"

Configuração via .env (ver .env.example):
    LLM_PROVIDER=anthropic|openai
    ANTHROPIC_API_KEY=... (ou OPENAI_API_KEY)
    LLM_MODEL=claude-sonnet-4-5 (opcional)
    LUMEN_OUTPUT_DIR=output (opcional)
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from dotenv import load_dotenv

from services.quality_accuracy import QualityAccuracyService
from services.llm.factory import get_provider
from services.llm.spec import DashboardSpec, GenerationResult
from services.llm.schema_hints import extract_hints


load_dotenv()


class LumenEngine:
    """Grava o DashboardSpec no disco depois de passar pela QA."""

    def __init__(
        self,
        output_dir: str | None = None,
        min_score: int = 60,
        strict: bool = True,
    ):
        output_dir = output_dir or os.getenv("LUMEN_OUTPUT_DIR", "output")
        self.output_dir = Path(output_dir)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.qa = QualityAccuracyService()
        self.min_score = min_score
        self.strict = strict

    def create_project(self, result: GenerationResult) -> Path:
        spec = result.spec
        payload = spec.model_dump()
        report = self.qa.validate(payload)
        print(report.pretty(), "\n")

        if self.strict and (not report.passed or report.score < self.min_score):
            raise RuntimeError(
                f"Quality Accuracy bloqueou a geração (score={report.score}, "
                f"erros={len(report.issues)}). Ajuste o prompt ou a saída do LLM."
            )

        project_path = self.output_dir / spec.project_name
        project_path.mkdir(parents=True, exist_ok=True)

        print(f"--- Gerando Dashboard: {spec.project_name} ---")
        print(f"Descrição: {spec.description}\n")

        for file_path, content in spec.files.items():
            full_path = project_path / file_path
            full_path.parent.mkdir(parents=True, exist_ok=True)
            full_path.write_text(content, encoding="utf-8")
            print(f"  [+] Criado: {file_path}")

        # Persiste relatório de qualidade + usage do LLM para auditoria.
        report_data = report.to_dict()
        report_data["llm"] = result.usage.model_dump()
        (project_path / "quality_report.json").write_text(
            json.dumps(report_data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        print(f"\nDashboard criado com sucesso em: {project_path}")
        print(f"Relatório: {project_path / 'quality_report.json'}")
        return project_path


def _load_system_prompt() -> str:
    path = Path("prompts/dashboard_agent.md")
    if not path.exists():
        raise FileNotFoundError(
            "prompts/dashboard_agent.md não encontrado — esse é o system prompt do gerador."
        )
    return path.read_text(encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="Lumen — Gerador de Dashboards via LLM.")
    parser.add_argument("prompt", type=str, help="Pedido em linguagem natural.")
    parser.add_argument("--provider", choices=["anthropic", "openai"], default=None,
                        help="Força um provider. Sem flag, usa LLM_PROVIDER do .env.")
    parser.add_argument("--min-score", type=int,
                        default=int(os.getenv("LUMEN_MIN_SCORE", "60")),
                        help="Score mínimo da QA para aceitar o output (padrão 60).")
    parser.add_argument("--no-strict", action="store_true",
                        help="Não aborta em erros da QA — apenas reporta.")
    args = parser.parse_args()

    system_prompt = _load_system_prompt()
    provider = get_provider(args.provider)

    hints = extract_hints(args.prompt)
    if hints:
        print(f"Schema hints injetados ({len(hints)}):")
        for h in hints:
            print(f"  - {h}")
        print()

    print(f"Provider: {provider.name} ({provider.model})\n")
    result = provider.generate_dashboard(args.prompt, system_prompt, schema_hints=hints)

    engine = LumenEngine(min_score=args.min_score, strict=not args.no_strict)
    engine.create_project(result)


if __name__ == "__main__":
    main()
