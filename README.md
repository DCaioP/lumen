# 🌟 Lumen — Gerador de Dashboards com IA

Plataforma interna do Kromos para gerar dashboards interativos (HTML/CSS/JS) e
backends de exemplo (FastAPI + Pandas) a partir de prompts em linguagem
natural, integrando dados do **Protheus (Oracle)** e **Metrics (SQL Server)**.

## Arquitetura

```
┌──────────────┐      ┌────────────────────┐      ┌──────────────────┐
│  React SPA   │◄────►│   FastAPI Gateway  │◄────►│ LLM Provider     │
│  (web/)      │      │   (app/)           │      │ (Anthropic|OpenAI│
│              │      │   - /api/dashboards│      │                  │
│              │      │   - /api/health    │      └──────────────────┘
└──────────────┘      │   - SSE /stream    │
                      │                    │      ┌──────────────────┐
                      │   Quality Accuracy │      │ Protheus (Oracle)│
                      │   Schema hints     │◄────►│ Metrics (MSSQL)  │
                      │   SQLite history   │      └──────────────────┘
                      └────────────────────┘
                              │
                              ▼
                      ┌────────────────────┐
                      │   output/<name>/   │
                      │   - index.html     │
                      │   - script.js      │
                      │   - backend/       │  ← artefato; NÃO roda na Lumen
                      └────────────────────┘
```

- **`services/quality_accuracy.py`** valida tudo que vem do LLM (estrutura,
  paths, HTML/JS/Python, SQL, consistência fetch↔endpoint) antes de gravar.
- **`services/llm/`** abstrai providers (Anthropic + OpenAI) com contrato
  Pydantic único (`DashboardSpec`) e prompt caching no Claude.
- **`services/llm/schema_hints.py`** injeta tabelas Protheus reais no system
  prompt baseado em palavras-chave do prompt do usuário.
- **`app/`** é o gateway FastAPI: gera, lista, serve preview com CSP, faz
  re-QA standalone e expõe SSE de progresso.
- **`web/`** é a SPA React (Vite + TS + Tailwind) servida pelo próprio FastAPI.

## Setup

### Dependências

```bash
# Python
uv sync

# Frontend
cd web && npm install
```

### Variáveis de ambiente

Copie `.env.example` para `.env` e preencha:

```bash
LLM_PROVIDER=anthropic          # ou openai
ANTHROPIC_API_KEY=sk-ant-...
# ORACLE_* e SQLSERVER_* para integração com Protheus/Metrics
```

## Como rodar (desenvolvimento)

Dois processos:

```bash
# 1) API + persistência (porta 8000)
#    Escopo do --reload apenas em código: do contrário a escrita em
#    output/, lumen.db ou web/dist dispara reload e mata requisições
#    de LLM em voo.
uv run uvicorn app.main:app --reload \
  --reload-dir app --reload-dir services --reload-dir prompts

# 2) Frontend hot-reload (porta 5173, proxya /api para :8000)
cd web && npm run dev
```

Abra `http://localhost:5173`.

> **Importante**: nunca use `--reload` sem `--reload-dir`. O default observa
> o CWD inteiro, e a Lumen escreve no `output/` e em `lumen.db` durante a
> geração — cada escrita matava o request anterior. Se quiser ler logs sem
> ruído de bibliotecas, `LUMEN_LOG_LEVEL=WARNING` corta tudo abaixo.

## Como rodar (produção mono)

```bash
cd web && npm run build       # gera web/dist/
cd .. && uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

O FastAPI passa a servir o SPA em `/` e a API em `/api/*` no mesmo processo.

## Como rodar via CLI

```bash
uv run python main.py "Dashboard de vendas mensais com 4 KPIs e gráfico de barras"
```

Flags:
- `--provider anthropic|openai` — força um provider (default vem de `.env`).
- `--min-score 60` — score mínimo da QA para aceitar (default 60).
- `--no-strict` — só reporta a QA em vez de abortar.

## Testes

```bash
uv run pytest tests/ -v
```

A bateria de testes congela o comportamento do `QualityAccuracyService` (9
cenários: golden file, payload malformado, path traversal, fetch mismatch,
SQL destrutivo, sintaxe Python, sem canvas, sem `consultar_*`, project_name
fora do kebab-case).

## Endpoints da API

| Método | Rota | Função |
|---|---|---|
| `POST` | `/api/dashboards` | Gera dashboard (síncrono) |
| `POST` | `/api/dashboards/stream` | Gera com SSE de progresso |
| `GET`  | `/api/dashboards` | Lista gerações do SQLite |
| `GET`  | `/api/dashboards/{name}` | Quality Report do projeto |
| `GET`  | `/api/dashboards/{name}/preview` | HTML do dashboard (com CSP rígida) |
| `GET`  | `/api/dashboards/{name}/files/{path}` | Assets (bloqueia `.py` e path traversal) |
| `POST` | `/api/dashboards/{name}/qa` | Re-roda QA contra arquivos atuais |
| `GET`  | `/api/health` | Status DB + LLM |

Rate limit padrão: 10 req/min em `/api/dashboards*` (usa IP).

## Avisos de segurança

A Lumen foi desenhada para **rodar em rede interna / localhost**. Não há:

- Autenticação — qualquer requisição alcança `/api/dashboards`.
- Isolamento de tenant — o `output/` é compartilhado.
- Auditoria de prompts além do registro em `lumen.db`.

Antes de expor publicamente:
1. Coloque atrás de auth (proxy reverso com OIDC, ou middleware FastAPI).
2. Restrinja `allow_origins` no CORS para origens conhecidas.
3. Aumente o rate limit ou troque para por-usuário (não por IP).
4. Avalie servir o preview de um domínio/subpath separado para o
   `iframe sandbox` ter efeito real (mesma origem derrota `allow-scripts`).

## Restrições importantes

- **Backends gerados** em `output/<name>/backend/` são **artefatos** — código
  de exemplo que o usuário pode rodar à parte. A Lumen **não executa** eles.
- O endpoint `/api/dashboards/{name}/files/{path}` **bloqueia `.py`** para evitar
  servir código fonte como se fosse asset.
- O LLM pode gerar JS — sempre passa pelo `iframe sandbox` na UI + CSP no
  endpoint de preview. Não confie no output do LLM como código de produção.

## Logging

JSON line em stderr, configurado por `services/logging_setup.py`. Cada
`dashboard.generated` registra `provider`, `model`, `score`, `tokens_in`,
`tokens_out` e `cache_read_tokens` — para monitorar custo e qualidade.

Variáveis: `LUMEN_LOG_LEVEL=DEBUG|INFO|WARNING|ERROR`.
