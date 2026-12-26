from typing import Optional

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings

engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    pool_timeout=settings.db_pool_timeout_seconds,
    pool_recycle=settings.db_pool_recycle_seconds,
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def pool_stats() -> dict:
    """Return non-sensitive SQLAlchemy pool counters for health/metrics endpoints."""
    pool = engine.pool
    stats: dict[str, object] = {"pool_class": type(pool).__name__}
    for key, fn in (("checked_out", "checkedout"), ("checked_in", "checkedin"),
                    ("overflow", "overflow"), ("size", "size")):
        getter = getattr(pool, fn, None)
        if callable(getter):
            try:
                stats[key] = int(getter())
            except Exception:
                stats[key] = None
    # SQLAlchemy reports negative overflow while the pool is below its base size;
    # expose the current overflow connections as a non-negative gauge.
    if isinstance(stats.get("overflow"), int):
        stats["overflow"] = max(0, stats["overflow"])
    max_overflow = getattr(pool, "_max_overflow", None)
    if isinstance(max_overflow, int):
        stats["max_overflow"] = max(0, max_overflow)
        stats["capacity"] = (stats.get("size") or 0) + stats["max_overflow"]
    return stats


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
