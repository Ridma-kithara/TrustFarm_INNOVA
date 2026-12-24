"""Versioned, idempotent SQL migration runner using the owner connection."""
from __future__ import annotations

import logging
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

from .config import settings

log = logging.getLogger("trustfarm.migrations")
MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def owner_engine() -> Engine:
    url = settings.migration_database_url or settings.database_url
    return create_engine(url, pool_pre_ping=True)


def _sql_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def run_migrations(target_engine: Engine | None = None) -> list[str]:
    eng = target_engine or owner_engine()
    applied: list[str] = []
    with eng.begin() as conn:
        conn.execute(text("SELECT pg_advisory_xact_lock(78234123)"))
        conn.execute(
            text(
                """CREATE TABLE IF NOT EXISTS schema_migrations (
                    version TEXT PRIMARY KEY,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )"""
            )
        )
        done = {row[0] for row in conn.execute(text("SELECT version FROM schema_migrations"))}
        for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
            version = path.name
            if version in done:
                continue
            log.info("Applying migration %s", version)
            sql = path.read_text()
            # Run each migration inside the same transaction as its version record.
            raw = conn.connection
            with raw.cursor() as cur:
                cur.execute(sql)
            conn.execute(text("INSERT INTO schema_migrations (version) VALUES (:v)"), {"v": version})
            applied.append(version)
        # Ensure the runtime role exists with the configured login password and RLS grants.
        exists = conn.execute(text("SELECT 1 FROM pg_roles WHERE rolname = 'tf_app'")).scalar()
        if exists:
            conn.execute(text(f"ALTER ROLE tf_app WITH LOGIN PASSWORD {_sql_literal(settings.app_db_password)}"))
    eng.dispose()
    return applied


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    print("Applied:", run_migrations())
