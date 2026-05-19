# Lumen — Identidade da Aplicação

Este arquivo descreve a **aplicação Lumen em si** (a meta-app que recebe prompts do
usuário e gera dashboards). NÃO é o prompt enviado ao LLM gerador — esse é o
`dashboard_agent.md`.

## O que é
- Plataforma web interna do Kromos para criar dashboards via linguagem natural.
- Stack: FastAPI (backend/API) + React/Vite (frontend) + SQLite (histórico) +
  Anthropic Claude / OpenAI GPT (gerador) + Oracle Protheus / SQL Server Metrics
  (origem de dados dos dashboards gerados).

## Distinção crítica de regras
- A regra do `dashboard_agent.md` que proíbe React/Vue/Angular vale **somente
  para o código gerado** (os arquivos do dashboard que vão para `output/`).
- A UI da própria Lumen (em `web/`) usa React, TypeScript e Tailwind sem
  restrição — é o ambiente onde o usuário interage com a app, não um artefato
  entregue ao usuário leigo.

## Contratos importantes
- O LLM **deve** retornar JSON no formato `DashboardSpec`
  (`services/llm/spec.py`): `{project_name, description, files: {path: content}}`.
- Todo output passa pelo `QualityAccuracyService` antes de virar arquivos no
  disco. Score mínimo padrão: 60.
- Backends gerados em `output/<name>/backend/` são **artefatos**, não rodam dentro
  da Lumen. O usuário roda à parte com `uv run uvicorn ...` se quiser API.
