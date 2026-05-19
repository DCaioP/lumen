from fastapi import FastAPI
from fastapi.responses import JSONResponse
from datetime import datetime, timedelta
import pandas as pd
from services.database import consultar_protheus

app = FastAPI(title="API Relatório Pedidos Compra")

@app.get("/api/pedidos-ultimos-6-meses")
def get_pedidos_ultimos_6_meses():
    """
    Retorna todos os pedidos de compra dos últimos 6 meses agrupados por fornecedor.
    Integra dados das tabelas SC7010 (Pedidos) e SA2010 (Fornecedores).
    """
    try:
        # Calcular data de 6 meses atrás
        data_seis_meses_atras = (datetime.now() - timedelta(days=180)).strftime('%Y%m%d')
        data_hoje = datetime.now().strftime('%Y%m%d')
        
        # Query para buscar pedidos dos últimos 6 meses com dados do fornecedor
        query = f"""
        SELECT 
            SC7.C7_FILIAL,
            SC7.C7_NUM,
            SC7.C7_FORNECE,
            SC7.C7_EMISSAO,
            SC7.C7_TOTAL,
            SA2.A2_NOME
        FROM SC7010 SC7
        INNER JOIN SA2010 SA2 ON SA2.A2_FILIAL = SC7.C7_FILIAL 
                             AND SA2.A2_COD = SC7.C7_FORNECE
        WHERE SC7.C7_EMISSAO BETWEEN '{data_seis_meses_atras}' AND '{data_hoje}'
        ORDER BY SC7.C7_FORNECE, SC7.C7_EMISSAO DESC
        """
        
        # Executar consulta no Protheus
        df = consultar_protheus(query)
        
        # Se não houver dados, retornar lista vazia
        if df.empty:
            return {"data": [], "message": "Nenhum pedido encontrado nos últimos 6 meses"}
        
        # Formatar dados para retorno
        df['c7_emissao'] = pd.to_datetime(df['C7_EMISSAO'], format='%Y%m%d', errors='coerce')
        df['c7_total'] = pd.to_numeric(df['C7_TOTAL'], errors='coerce')
        
        # Criar resposta em formato dicionário
        resultado = []
        for _, row in df.iterrows():
            resultado.append({
                'c7_filial': str(row['C7_FILIAL']).strip(),
                'c7_num': str(row['C7_NUM']).strip(),
                'c7_fornece': str(row['C7_FORNECE']).strip(),
                'c7_emissao': row['c7_emissao'].strftime('%Y-%m-%d') if pd.notna(row['c7_emissao']) else '',
                'c7_total': float(row['c7_total']) if pd.notna(row['c7_total']) else 0.0,
                'a2_nome': str(row['A2_NOME']).strip()
            })
        
        return resultado
        
    except Exception as e:
        # Log do erro para debug
        print(f"Erro ao buscar pedidos: {str(e)}")
        return JSONResponse(
            status_code=500,
            content={"error": "Erro ao buscar dados do banco de dados", "detail": str(e)}
        )

@app.get("/api/saude")
def saude():
    """
    Endpoint de verificação de saúde da API.
    """
    return {"status": "OK", "timestamp": datetime.now().isoformat()}

if __name__ == "__main__":
    import uvicorn
    # Rodar servidor em localhost:8000
    uvicorn.run(app, host="0.0.0.0", port=8000)