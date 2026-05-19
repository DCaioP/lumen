import pandas as pd
import urllib
from sqlalchemy import create_engine, text, exc
import os
from dotenv import load_dotenv

from services.logging_setup import get_logger

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(BASE_DIR, '.env'))

log = get_logger(__name__)

_engines_cache = {}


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

    return create_engine(connection_string)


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

    return create_engine(connection_string)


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
    """
    oracle_schema = os.getenv('ORACLE_SCHEME')

    engine = get_engine('oracle', env)

    try:
        with engine.connect() as conn:
            conn.execute(text(f"ALTER SESSION SET CURRENT_SCHEMA = {oracle_schema}"))

            df = pd.read_sql(text(query), con=conn)
        return df
    except exc.SQLAlchemyError as e:
        log.error("db.oracle.query_failed", extra={"env": env, "error": str(e)})
        return pd.DataFrame()


def consultar_metrics(query: str, env: str = 'PROD') -> pd.DataFrame:
    """
    Executa uma query no banco MS SQL Server (Metrics).
    Usa tratamento agressivo de encoding para evitar erros de decodificação.
    """
    engine = get_engine('sqlserver', env)

    try:
        with engine.connect() as conn:
            # Tenta primeira opção: sem tratamento especial
            try:
                df = pd.read_sql(text(query), con=conn)
                return df
            except Exception as first_error:
                log.warning("db.sqlserver.attempt_1_failed",
                            extra={"env": env, "error_type": type(first_error).__name__})

                # Abordagem 2: Processar linha por linha com tratamento de encoding
                try:
                    result_proxy = conn.execute(text(query))
                    rows = []
                    columns = [col for col in result_proxy.keys()]

                    for row in result_proxy:
                        cleaned_row = {}
                        for i, col_name in enumerate(columns):
                            value = row[i]
                            # Trata cada valor individualmente
                            if isinstance(value, bytes):
                                try:
                                    cleaned_row[col_name] = value.decode('utf-8', errors='replace')
                                except:
                                    cleaned_row[col_name] = str(value)
                            else:
                                cleaned_row[col_name] = value
                        rows.append(cleaned_row)

                    if rows:
                        df = pd.DataFrame(rows)
                        return df
                    else:
                        return pd.DataFrame()

                except Exception as second_error:
                    log.error("db.sqlserver.attempt_2_failed", extra={
                        "env": env,
                        "error_type": type(second_error).__name__,
                        "error": str(second_error)[:200],
                    })
                    return pd.DataFrame()

    except Exception as e:
        log.error("db.sqlserver.query_failed",
                  extra={"env": env, "error_type": type(e).__name__})
        return pd.DataFrame()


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
