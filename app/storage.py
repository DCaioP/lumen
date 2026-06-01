"""
Persistência de gerações via SQLAlchemy.

Tabela única `generations` com:
  - id, prompt, prompt_hash (sha256 do prompt+provider+agent_md_hash) — dedup
  - provider, model, agent_md_hash
  - score, project_path
  - tokens_in, tokens_out, cache_read_tokens, cache_write_tokens
  - created_at

Backend padrão: SQLite local em `lumen.db` (configurável via `LUMEN_DB_PATH`).
Para histórico compartilhado entre vários usuários/máquinas, defina
`LUMEN_DATABASE_URL` com qualquer URL SQLAlchemy — ex.:
  mssql+pyodbc://user:pass@host:port/LumenHistory?driver=ODBC+Driver+17+for+SQL+Server
  postgresql+psycopg://user:pass@host/lumen
  sqlite:////mnt/shared/lumen.db
Quando setado, sobrepõe o SQLite local. O schema é criado automaticamente.
"""

from __future__ import annotations

import hashlib
import os
from datetime import datetime
from pathlib import Path

from sqlalchemy import Integer, String, Text, DateTime, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, Session


class Base(DeclarativeBase):
    pass


class Generation(Base):
    __tablename__ = "generations"

    id: Mapped[int] = mapped_column(primary_key=True)
    prompt: Mapped[str] = mapped_column(Text)
    prompt_hash: Mapped[str] = mapped_column(String(64), index=True)
    provider: Mapped[str] = mapped_column(String(32))
    model: Mapped[str] = mapped_column(String(64))
    agent_md_hash: Mapped[str] = mapped_column(String(64))
    project_name: Mapped[str] = mapped_column(String(128))
    project_path: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, default="")
    score: Mapped[int] = mapped_column(Integer, default=0)
    tokens_in: Mapped[int] = mapped_column(Integer, default=0)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0)
    cache_read_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_write_tokens: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


def _db_path() -> Path:
    return Path(os.getenv("LUMEN_DB_PATH", "lumen.db"))


def _database_url() -> str:
    """
    Resolve a URL do SQLAlchemy.
      1) `LUMEN_DATABASE_URL` — usado direto se presente (qualquer dialeto).
      2) Fallback: SQLite local apontado por `LUMEN_DB_PATH`.
    """
    url = os.getenv("LUMEN_DATABASE_URL")
    if url:
        return url
    return f"sqlite:///{_db_path()}"


_engine = None


def get_engine():
    global _engine
    if _engine is None:
        _engine = create_engine(_database_url(), future=True)
        Base.metadata.create_all(_engine)
    return _engine


def compute_prompt_hash(prompt: str, provider: str, agent_md_hash: str) -> str:
    h = hashlib.sha256()
    h.update(prompt.encode("utf-8"))
    h.update(b"|")
    h.update(provider.encode("utf-8"))
    h.update(b"|")
    h.update(agent_md_hash.encode("utf-8"))
    return h.hexdigest()


def hash_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def insert_generation(**fields) -> Generation:
    engine = get_engine()
    with Session(engine) as session:
        gen = Generation(**fields)
        session.add(gen)
        session.commit()
        session.refresh(gen)
        return gen


def list_generations(limit: int = 100) -> list[Generation]:
    engine = get_engine()
    with Session(engine) as session:
        stmt = select(Generation).order_by(Generation.created_at.desc()).limit(limit)
        return list(session.scalars(stmt).all())


def find_by_project_name(name: str) -> Generation | None:
    engine = get_engine()
    with Session(engine) as session:
        stmt = select(Generation).where(Generation.project_name == name).order_by(
            Generation.created_at.desc()
        ).limit(1)
        return session.scalars(stmt).first()
