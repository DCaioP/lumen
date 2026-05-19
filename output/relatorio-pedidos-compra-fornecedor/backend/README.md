# Relatório de Pedidos de Compra - Backend

API FastAPI para extrair e servir dados de pedidos de compra do Protheus.

## Instalação

```bash
cd backend
poetry install
```

## Configuração

1. Crie um arquivo `.env` baseado em `.env.example`
2. Configure as credenciais do Protheus (Oracle)

## Execução

```bash
poetry run uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

A API estará disponível em `http://localhost:8000`

## Endpoints

### GET /api/pedidos-ultimos-6-meses
Retorna todos os pedidos de compra dos últimos 6 meses com informações do fornecedor.

**Resposta:**
```json
[
  {
    "c7_filial": "01",
    "c7_num": "000001",
    "c7_fornece": "0001",
    "c7_emissao": "2024-06-15",
    "c7_total": 15000.50,
    "a2_nome": "Fornecedor XYZ"
  }
]
```

### GET /api/saude
Verifica se a API está ativa.

## Notas

- Os dados são consultados diretamente do banco Protheus via módulo `services/database.py`
- A consulta filtra automaticamente os últimos 6 meses
- Todos os valores monetários estão em reais (BRL)