"""
Testes do SQL guard (services/sql_guard.validate_query).

Cobre o que o endpoint /api/data/query precisa garantir antes de tocar no banco.
"""

from __future__ import annotations

import pytest

from services.sql_guard import SqlGuardError, validate_query


# Aceitação --------------------------------------------------------------

@pytest.mark.parametrize("query", [
    "SELECT 1 FROM DUAL",
    "select 1",
    "WITH t AS (SELECT 1) SELECT * FROM t",
    "  SELECT C7_NUM FROM SC7010 WHERE C7_FILIAL = '01'  ",
    "SELECT 1 FROM DUAL;",   # ';' final é tolerado
])
def test_select_e_with_passam(query):
    safe = validate_query(query)
    assert safe.upper().startswith(("SELECT", "WITH"))
    assert not safe.endswith(";")


# DDL / DML bloqueados ---------------------------------------------------

@pytest.mark.parametrize("query, expected_word", [
    ("DROP TABLE SC7010", "DROP"),
    ("delete from SC7010", "DELETE"),
    ("INSERT INTO foo VALUES (1)", "INSERT"),
    ("UPDATE foo SET x = 1", "UPDATE"),
    ("ALTER TABLE foo ADD col INT", "ALTER"),
    ("CREATE TABLE foo (id INT)", "CREATE"),
    ("TRUNCATE TABLE SC7010", "TRUNCATE"),
    ("MERGE INTO foo USING bar", "MERGE"),
    ("GRANT SELECT ON foo TO bar", "GRANT"),
    ("EXEC sp_xp_cmdshell 'dir'", "EXEC"),
])
def test_ddl_dml_bloqueado(query, expected_word):
    with pytest.raises(SqlGuardError) as exc_info:
        validate_query(query)
    # A mensagem deve citar o primeiro token OU a palavra proibida
    assert expected_word in str(exc_info.value).upper()


# Injection via comentário/concat ----------------------------------------

def test_select_com_drop_no_meio_bloqueia():
    """SQL injection clássico: SELECT real seguido de DROP."""
    q = "SELECT 1 FROM DUAL; DROP TABLE SC7010"
    with pytest.raises(SqlGuardError):
        validate_query(q)


def test_multiplos_statements_bloqueados():
    q = "SELECT 1; SELECT 2"
    with pytest.raises(SqlGuardError, match="apenas um statement"):
        validate_query(q)


# Edge cases -------------------------------------------------------------

def test_query_vazia():
    with pytest.raises(SqlGuardError):
        validate_query("")


def test_query_so_espacos():
    with pytest.raises(SqlGuardError):
        validate_query("   \n  \t  ")


def test_query_nao_string():
    with pytest.raises(SqlGuardError):
        validate_query(None)  # type: ignore[arg-type]


def test_query_muito_longa():
    q = "SELECT " + "x," * 10_000 + " 1"
    with pytest.raises(SqlGuardError, match="muito longa"):
        validate_query(q)


def test_primeiro_token_nao_palavra():
    with pytest.raises(SqlGuardError):
        validate_query("123 SELECT 1")
