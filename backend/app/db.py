from typing import Optional

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings

engine = create_engine(settings.database_url, pool_pre_ping=True, pool_size=10, max_overflow=20)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


_DEFAULTS = {
    "app.current_org_id": "",
    "app.current_user_id": "",
    "app.is_platform": "off",
}


@event.listens_for(Session, "after_begin")
def _apply_tenant_context(session: Session, transaction, connection) -> None:
    """Re-apply transaction-local tenant settings at the start of every transaction.

    SET LOCAL (set_config(..., true)) is transaction scoped, so settings cannot leak
    across pooled connections. The values are stored in session.info by set_context().
    """
    values = {**_DEFAULTS, **session.info.get("tf_context", {})}
    for key, value in values.items():
        connection.execute(text("SELECT set_config(:k, :v, true)"), {"k": key, "v": str(value)})


def set_context(
    db: Session,
    *,
    org_id: Optional[int] = None,
    user_id: Optional[int] = None,
    platform: bool = False,
) -> None:
    """Bind the database session to an organisation/user for RLS enforcement."""
    ctx = {
        "app.current_org_id": str(org_id) if org_id is not None else "",
        "app.current_user_id": str(user_id) if user_id is not None else "",
        "app.is_platform": "on" if platform else "off",
    }
    db.info["tf_context"] = ctx
    # Apply immediately if a transaction is already open on this session.
    if db.in_transaction():
        for key, value in ctx.items():
            db.execute(text("SELECT set_config(:k, :v, true)"), {"k": key, "v": value})


def clear_context(db: Session) -> None:
    restore_context(db, dict(_DEFAULTS))


def get_context(db: Session) -> dict:
    return {**_DEFAULTS, **db.info.get("tf_context", {})}


def restore_context(db: Session, ctx: dict) -> None:
    values = {**_DEFAULTS, **(ctx or {})}
    db.info["tf_context"] = values
    if db.in_transaction():
        for key, value in values.items():
            db.execute(text("SELECT set_config(:k, :v, true)"), {"k": key, "v": str(value)})


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
