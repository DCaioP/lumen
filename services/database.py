import os
import time
import urllib

import pandas as pd
from dotenv import load_dotenv
from sqlalchemy import create_engine, exc, text

from services.logging_setup import get_logger

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(BASE_DIR, '.env'))

log = get_logger(__name__)

_engines_cache = {}

# Quanto esperar pelo TCP handshake antes de desistir de uma nova conexão Oracle.
ORACLE_TCP_CONNECT_TIMEOUT = int(os.getenv("ORACLE_TCP_CONNECT_TIMEOUT", "5"))
# Recicla conexões idle no pool após N segundos. Evita reaproveitar socket morto.
POOL_RECYCLE_SECONDS = int(os.getenv("LUMEN_DB_POOL_RECYCLE", "900"))
# Tentativas extras para erros transitórios (timeout / conexão derrubada).
TRANSIENT_RETRIES = int(os.getenv("LUMEN_DB_TRANSIENT_RETRIES", "1"))


def _is_transient(error: BaseException) -> bool:
    """Heurística: timeout TCP, conexão fechada/resetada — vale a pena retentar."""
    msg = str(error).lower()
    return (
        "timed out" in msg
        or "timeout" in msg
        or "dpy-6005" in msg  # oracledb: cannot connect to database
        or "dpy-4011" in msg  # oracledb: connection lost
        or "10054" in msg     # WinSock: connection reset by peer
        or "08s01" in msg     # ODBC: communication link failure
    )


def _criar_engine_oracle(env: str):
    """
    Instancia o engine do Oracle.
    Busca as variáveis dinamicamente baseadas no ambiente (PROD ou DEV),
    mas utiliza uma senha fixa compartilhada (ORACLE_PASSWORD).
    """
    prefix = f"ORACLE_{env.upper()}"

    user = os.getenv('ORACLE_USER')

    password_raw = os.getenv('ORACLE_PASSWORD')

    password_encoded = urllib.parse.quote_plus(password_raw)
    host = os.getenv('ORACLE_HOST')
    port = os.getenv(f'{prefix}_PORT')
    service_name = os.getenv(f'{prefix}_SERVICE_NAME')

    connection_string = f"oracle+oracledb://{user}:{password_encoded}@{host}:{port}/?service_name={service_name}"

    return create_engine(
        connection_string,
        pool_pre_ping=True,
        pool_recycle=POOL_RECYCLE_SECONDS,
        connect_args={"tcp_connect_timeout": ORACLE_TCP_CONNECT_TIMEOUT},
    )


def _criar_engine_sqlserver(env: str):
    """
    Instancia o engine do SQL Server.
    Compartilha HOST/USER/PASS, mas altera o DB com base no ambiente (PROD ou DEV).
    """
    user = os.getenv('SQLSERVER_USER')
    password_raw = os.getenv('SQLSERVER_PASSWORD')

    if not password_raw:
        raise ValueError("Senha do SQL Server não encontrada no .env")

    password_encoded = urllib.parse.quote_plus(password_raw)
    host = os.getenv('SQLSERVER_HOST')
    port = os.getenv('SQLSERVER_PORT')

    if env.upper() == 'PROD':
        db = os.getenv('SQLSERVER_DB_PROD')
    else:
        db = os.getenv('SQLSERVER_DB_DEV')

    driver = "ODBC+Driver+17+for+SQL+Server"

    connection_string = f"mssql+pyodbc://{user}:{password_encoded}@{host}:{port}/{db}?driver={driver}"

    return create_engine(
        connection_string,
        pool_pre_ping=True,
        pool_recycle=POOL_RECYCLE_SECONDS,
    )


def get_engine(db_type: str, env: str = 'PROD'):
    """
    Retorna o engine de conexão, criando-o se necessário.
    """
    key = (db_type.lower(), env.upper())
    if key not in _engines_cache:
        if key[0] == 'oracle':
            _engines_cache[key] = _criar_engine_oracle(env)
        elif key[0] == 'sqlserver':
            _engines_cache[key] = _criar_engine_sqlserver(env)
        else:
            raise ValueError(f"Tipo de banco desconhecido: {db_type}")
    return _engines_cache[key]


def consultar_protheus(query: str, env: str = 'PROD') -> pd.DataFrame:
    """
    Executa uma query no banco Oracle (Protheus).
    O Schema é definido pela variável de ambiente ORACLE_SCHEME.

    Faz retry curto em erros transitórios (timeout/conexão derrubada). Se
    esgotar as tentativas, propaga o erro — o caller (`/api/data/query` etc.)
    consegue retornar 502 em vez de um DF vazio que parece "0 linhas".
    """
    oracle_schema = os.getenv('ORACLE_SCHEME')

    engine = get_engine('oracle', env)

    last_error: BaseException | None = None
    for attempt in range(TRANSIENT_RETRIES + 1):
        try:
            with engine.connect() as conn:
                conn.execute(text(f"ALTER SESSION SET CURRENT_SCHEMA = {oracle_schema}"))
                df = pd.read_sql(text(query), con=conn)
            return df
        except exc.SQLAlchemyError as e:
            last_error = e
            transient = _is_transient(e)
            log.error("db.oracle.query_failed", extra={
                "env": env,
                "attempt": attempt + 1,
                "transient": transient,
                "error": str(e),
            })
            if not transient or attempt >= TRANSIENT_RETRIES:
                raise
            time.sleep(0.5 * (attempt + 1))  # backoff curto: 0.5s, 1.0s, ...

    # Inalcançável: o loop sempre retorna ou levanta. Defensivo.
    assert last_error is not None
    raise last_error


def _consultar_metrics_once(query: str, env: str) -> pd.DataFrame:
    """
    Uma tentativa contra SQL Server. Tenta primeiro `pd.read_sql`; se falhar
    por encoding/decodificação, refaz linha-a-linha com tratamento defensivo
    de bytes. Erros de conexão (timeout etc.) sobem para o caller decidir
    retry. Retorna DF com 0 linhas só quando o banco respondeu sem linhas.
    """
    engine = get_engine('sqlserver', env)
    with engine.connect() as conn:
        try:
            return pd.read_sql(text(query), con=conn)
        except exc.SQLAlchemyError:
            # Falha de conexão / SQL inválido — propaga sem fallback.
            raise
        except Exception as first_error:
            # Tipicamente UnicodeDecodeError do pyodbc/pandas.
            log.warning("db.sqlserver.attempt_1_failed",
                        extra={"env": env, "error_type": type(first_error).__name__})

            result_proxy = conn.execute(text(query))
            columns = [col for col in result_proxy.keys()]
            rows = []
            for row in result_proxy:
                cleaned_row = {}
                for i, col_name in enumerate(columns):
                    value = row[i]
                    if isinstance(value, bytes):
                        try:
                            cleaned_row[col_name] = value.decode('utf-8', errors='replace')
                        except Exception:
                            cleaned_row[col_name] = str(value)
                    else:
                        cleaned_row[col_name] = value
                rows.append(cleaned_row)
            return pd.DataFrame(rows, columns=columns)


def consultar_metrics(query: str, env: str = 'PROD') -> pd.DataFrame:
    """
    Executa uma query no SQL Server (Metrics) com fallback de encoding e
    retry curto em erros transitórios. Se esgotar tentativas, propaga.
    """
    last_error: BaseException | None = None
    for attempt in range(TRANSIENT_RETRIES + 1):
        try:
            return _consultar_metrics_once(query, env)
        except exc.SQLAlchemyError as e:
            last_error = e
            transient = _is_transient(e)
            log.error("db.sqlserver.query_failed", extra={
                "env": env,
                "attempt": attempt + 1,
                "transient": transient,
                "error_type": type(e).__name__,
                "error": str(e)[:200],
            })
            if not transient or attempt >= TRANSIENT_RETRIES:
                raise
            time.sleep(0.5 * (attempt + 1))

    assert last_error is not None
    raise last_error


def testar_conexoes():
    """Retorna o status de saúde de ambos os bancos."""
    status = {
        'oracle': {'connected': False, 'message': 'Não testado'},
        'sqlserver': {'connected': False, 'message': 'Não testado'}
    }

    # Teste Oracle
    try:
        engine_ora = get_engine('oracle')
        with engine_ora.connect() as conn:
            conn.execute(text("SELECT 1 FROM DUAL"))
            status['oracle'] = {'connected': True, 'message': 'Operacional'}
    except Exception as e:
        status['oracle'] = {'connected': False, 'message': str(e)}

    # Teste SQL Server
    try:
        # Verifica se o driver está instalado antes de tentar
        import pyodbc
        engine_sql = get_engine('sqlserver')
        with engine_sql.connect() as conn:
            conn.execute(text("SELECT 1"))
            status['sqlserver'] = {'connected': True, 'message': 'Operacional'}
    except ImportError:
        status['sqlserver'] = {'connected': False, 'message': 'Driver pyodbc não instalado no ambiente'}
    except Exception as e:
        status['sqlserver'] = {'connected': False, 'message': str(e)}

    return status


def consultar_custom(query: str, db_type: str) -> pd.DataFrame:
    """Executa uma query customizada para validação."""
    if db_type == 'oracle':
        return consultar_protheus(query)
    else:
        return consultar_metrics(query)
