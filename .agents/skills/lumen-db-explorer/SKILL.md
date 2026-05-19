---
name: lumen-db-explorer
description: Descobre tabelas e colunas no banco de dados via MCP para gerar contextos de dashboards Lumen. Use quando o usuário pedir um dashboard baseado em dados reais do banco.
---

# Lumen DB Explorer Skill

Esta skill orienta o agente na exploração de bancos de dados através de ferramentas MCP para fornecer o contexto necessário ao **Lumen Agent** na geração de dashboards.

## Quando usar esta skill

- Use quando o usuário solicitar um dashboard que dependa de dados de um banco de dados (SQL Server, Oracle, Postgres, etc) ou dados do Metrics ou Protheus.
- Use para identificar quais tabelas contêm as informações solicitadas (ex: "vendas", "clientes", "logs").
- Use para extrair o esquema (colunas e tipos) das tabelas antes de gerar o código do dashboard.

## Fluxo de Execução

Siga rigorosamente estes passos ao ativar esta skill:

### 1. Descoberta de Tabelas (Discovery)
Utilize as ferramentas de listagem de tabelas do MCP disponível (ex: `list_tables` ou similar).
- Procure por padrões de nomes relacionados ao pedido do usuário.
- Se houver muitas tabelas, use ferramentas de busca ou filtre por esquemas relevantes.

### 2. Inspeção de Esquema (Introspection)
Para cada tabela candidata identificada:
- Utilize ferramentas de descrição de tabela (ex: `describe_table` ou `get_schema`).
- Identifique colunas de métricas (valores numéricos), dimensões (categorias, nomes) e colunas temporais (datas).

### 3. Geração de Contexto para o Lumen
Após coletar os metadados, formate um resumo para o agente principal contendo:
- **Tabelas selecionadas:** Nome das tabelas.
- **Colunas relevantes:** Nome e tipo das colunas que serão usadas nos gráficos e KPIs.
- **Exemplo de Query:** Sugira uma query SQL básica para extrair os dados necessários.

### 4. Integração com o Dashboard
Instrua o agente a gerar o código seguindo os princípios do Lumen:
- **Frontend:** HTML/JS que consome os dados (pode ser via mock inicial ou endpoint real).
- **Backend (FastAPI):** Deve conter os endpoints que executam as queries SQL no banco via as credenciais seguras do ambiente.

## Melhores Práticas

- **Segurança:** Nunca exponha senhas ou strings de conexão no código gerado. Use placeholders ou variáveis de ambiente.
- **Performance:** Sugira o uso de `LIMIT` em queries de exploração para não sobrecarregar o banco.
- **Simplicidade:** Mantenha as queries SQL focadas apenas no que o dashboard precisa exibir.
