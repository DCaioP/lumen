from pathlib import Path
import sys
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parents[1]
sys.path.append(str(ROOT_DIR))

from services.database import consultar_protheus

app = FastAPI(
    title="Relatório Protheus - Pedidos e Notas",
    description="API que retorna a relação entre pedidos de compra e notas de entrada do Protheus.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/api/relatorio-pedidos-notas")
def relatorio_pedidos_notas():
    """Retorna os indicadores e a relação entre pedidos de compra e notas de entrada."""
    query = """
    SELECT
        P.D5_FILIAL AS filial,
        P.D5_FORN AS fornecedor,
        TO_CHAR(P.D5_DTDIG, 'YYYY-MM') AS mes_periodo,
        COUNT(DISTINCT P.D5_NUM) AS pedidos_count,
        SUM(NVL(P.D5_VLRTOT, 0)) AS valor_pedidos,
        COUNT(DISTINCT N.C7_NUM) AS notas_count,
        SUM(NVL(N.C7_VLRNOT, 0)) AS valor_notas
    FROM SC5010 P
    LEFT JOIN SC7010 N
        ON N.C7_FORNEC = P.D5_FORN
        AND N.C7_FILIAL = P.D5_FILIAL
        AND TO_CHAR(N.C7_DATA, 'YYYY-MM') = TO_CHAR(P.D5_DTDIG, 'YYYY-MM')
    WHERE P.D5_DTDIG >= ADD_MONTHS(TRUNC(SYSDATE, 'MM'), -5)
    GROUP BY P.D5_FILIAL, P.D5_FORN, TO_CHAR(P.D5_DTDIG, 'YYYY-MM')
    ORDER BY mes_periodo DESC
    """

    df = consultar_protheus(query)
    if df.empty:
        return {
            "summary": {
                "total_pedidos": 0,
                "total_notas": 0,
                "total_valor_pedidos": 0.0,
                "total_valor_notas": 0.0,
                "percentual_cobertura": 0.0,
            },
            "records": [],
        }

    df = df.fillna({
        "pedidos_count": 0,
        "valor_pedidos": 0.0,
        "notas_count": 0,
        "valor_notas": 0.0,
        "fornecedor": "Não informado",
        "mes_periodo": "Não informado",
    })

    df["pedido_count"] = pd.to_numeric(df["pedidos_count"], errors="coerce").fillna(0).astype(int)
    df["notas_count"] = pd.to_numeric(df["notas_count"], errors="coerce").fillna(0).astype(int)
    df["valor_pedidos"] = pd.to_numeric(df["valor_pedidos"], errors="coerce").fillna(0.0)
    df["valor_notas"] = pd.to_numeric(df["valor_notas"], errors="coerce").fillna(0.0)

    total_pedidos = int(df["pedidos_count"].sum())
    total_notas = int(df["notas_count"].sum())
    total_valor_pedidos = float(df["valor_pedidos"].sum())
    total_valor_notas = float(df["valor_notas"].sum())
    percentual_cobertura = round((total_notas / total_pedidos * 100) if total_pedidos else 0.0, 2)

    summary = {
        "total_pedidos": total_pedidos,
        "total_notas": total_notas,
        "total_valor_pedidos": total_valor_pedidos,
        "total_valor_notas": total_valor_notas,
        "percentual_cobertura": percentual_cobertura,
    }

    records = df.to_dict(orient='records')
    return {"summary": summary, "records": records}
