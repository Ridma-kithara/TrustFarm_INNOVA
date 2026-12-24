"""Container-side database probe used by tests/platform_test.py.

Run inside the backend container with a JSON action argument on stdin:
    docker compose exec -T backend python - '<json>' < tests/db_probe.py
"""
import json
import sys
from datetime import date, datetime

from sqlalchemy import create_engine, text

from app.config import settings

payload = json.loads(sys.argv[1])
action = payload.get("action")


def _jsonable(value):
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, bytes):
        return value.decode(errors="replace")
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_jsonable(v) for v in value]
    return value


def owner_engine():
    return create_engine(settings.migration_database_url or settings.database_url)


def owner_exec(p):
    eng = owner_engine()
    results = []
    try:
        with eng.begin() as conn:
            for stmt in p["statements"]:
                try:
                    if p.get("continue_on_error"):
                        with conn.begin_nested():
                            res = conn.execute(text(stmt["sql"]), stmt.get("params") or {})
                            rows = [dict(r._mapping) for r in res] if res.returns_rows else []
                            results.append({"rows": _jsonable(rows), "rowcount": res.rowcount})
                    else:
                        res = conn.execute(text(stmt["sql"]), stmt.get("params") or {})
                        rows = [dict(r._mapping) for r in res] if res.returns_rows else []
                        results.append({"rows": _jsonable(rows), "rowcount": res.rowcount})
                except Exception as exc:
                    if not p.get("continue_on_error"):
                        raise
                    results.append({"error": str(exc).splitlines()[0][:400]})
    finally:
        eng.dispose()
    return {"results": results}


def rls_exec(p):
    """Execute steps as the least-privilege runtime role, with transaction-local contexts."""
    from app.db import engine as app_engine
    results = []
    conn = app_engine.connect()
    tx = None
    try:
        def ensure_tx():
            nonlocal tx
            if tx is None:
                tx = conn.begin()
        for step in p["steps"]:
            if step.get("new_tx") or tx is None:
                if tx is not None:
                    tx.commit()
                    tx = None
                tx = conn.begin()
            ctx = step.get("context")
            if ctx is not None:
                conn.execute(text("SELECT set_config('app.current_org_id', :v, true)"),
                             {"v": str(ctx.get("org_id") or "")})
                conn.execute(text("SELECT set_config('app.current_user_id', :v, true)"),
                             {"v": str(ctx.get("user_id") or "")})
                conn.execute(text("SELECT set_config('app.is_platform', :v, true)"),
                             {"v": "on" if ctx.get("platform") else "off"})
            if step.get("sql"):
                try:
                    sp = conn.begin_nested()
                    res = conn.execute(text(step["sql"]), step.get("params") or {})
                    rows = [dict(r._mapping) for r in res] if res.returns_rows else []
                    sp.commit()
                    results.append({"rows": _jsonable(rows), "rowcount": res.rowcount})
                except Exception as exc:
                    results.append({"error": str(exc).splitlines()[0][:400], "pgcode": getattr(getattr(exc, "orig", None), "pgcode", None)})
        if tx is not None:
            tx.commit()
            tx = None
    finally:
        conn.close()
    return {"results": results}


def cleanup(p):
    """Delete synthetic QA fixtures only (organisations with qa-e2e/qa-farm slugs and QA emails)."""
    eng = owner_engine()
    out = {}
    try:
        with eng.begin() as conn:
            conn.execute(text("SET LOCAL session_replication_role = replica"))
            org_ids = [r[0] for r in conn.execute(text(
                "SELECT id FROM organizations WHERE slug LIKE 'qa-e2e-%' OR slug LIKE 'qa-farm-%'"))]
            user_ids = [r[0] for r in conn.execute(text(
                "SELECT id FROM users WHERE email LIKE 'qa_e2e_%@trustfarm-qa.com' "
                "OR email LIKE 'qa_owner_%@trustfarm-qa.com' OR email LIKE 'qa_field_%@trustfarm-qa.com' "
                "OR email LIKE 'qa_%@trustfarm-qa.com'"))]
            out["org_ids"] = org_ids
            out["user_ids"] = user_ids
            # Resolve QA devices before org-scoped cleanup removes their parent rows.
            qa_devices = [r[0] for r in conn.execute(text(
                "SELECT id FROM devices WHERE serial_uid LIKE 'QA-E2E-%' OR serial_uid LIKE 'qa-e2e-%' "
                "OR (serial_uid LIKE 'QA-ESP-%' AND org_id IS NULL AND status = 'inventory')"))]
            if org_ids:
                tables = [r[0] for r in conn.execute(text(
                    "SELECT table_name FROM information_schema.columns WHERE table_schema='public' "
                    "AND column_name='org_id' AND table_name NOT IN ('organizations')"))]
                for table in tables:
                    conn.execute(text(f'DELETE FROM "{table}" WHERE org_id = ANY(:ids)'), {"ids": org_ids})
            if user_ids:
                for table in ("sessions", "memberships", "farm_assignments", "password_reset_tokens",
                              "notification_preferences", "notifications", "conversation_participants",
                              "assistant_threads"):
                    cols = [r[0] for r in conn.execute(text(
                        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' "
                        "AND table_name=:t"), {"t": table})]
                    col = "user_id" if "user_id" in cols else None
                    if col:
                        conn.execute(text(f'DELETE FROM "{table}" WHERE {col} = ANY(:ids)'), {"ids": user_ids})
            if qa_devices:
                for table in ("device_credentials", "device_assignments", "device_events", "provisioning_tokens"):
                    conn.execute(text(f'DELETE FROM "{table}" WHERE device_id = ANY(:ids)'), {"ids": qa_devices})
                conn.execute(text("UPDATE provisioning_tokens SET device_id = NULL WHERE device_id = ANY(:ids)"),
                             {"ids": qa_devices})
                conn.execute(text("DELETE FROM devices WHERE id = ANY(:ids)"), {"ids": qa_devices})
            # Dead letters from rejected QA probes can have org_id NULL; clean by QA UID too.
            conn.execute(text(
                "DELETE FROM telemetry_dead_letters WHERE org_id = ANY(:orgs) "
                "OR device_uid LIKE 'QA-E2E-%' OR device_uid LIKE 'qa-e2e-%' "
                "OR topic LIKE 'tf/v1/devices/QA-E2E-%' OR topic LIKE 'tf/v1/devices/qa-e2e-%'"),
                {"orgs": org_ids or [-1]})
            if user_ids:
                conn.execute(text("DELETE FROM service_grants WHERE user_id = ANY(:ids)"), {"ids": user_ids})
                conn.execute(text("DELETE FROM audit_logs WHERE actor_user_id = ANY(:ids)"), {"ids": user_ids})
                conn.execute(text("DELETE FROM users WHERE id = ANY(:ids)"), {"ids": user_ids})
            if org_ids:
                conn.execute(text("DELETE FROM audit_logs WHERE org_id = ANY(:ids)"), {"ids": org_ids})
                conn.execute(text("DELETE FROM organizations WHERE id = ANY(:ids)"), {"ids": org_ids})
            out["deleted"] = True
    finally:
        eng.dispose()
    return out


if action == "owner_exec":
    result = owner_exec(payload)
elif action == "rls_exec":
    result = rls_exec(payload)
elif action == "cleanup":
    result = cleanup(payload)
else:
    raise SystemExit(f"unknown action {action!r}")
print(json.dumps(result, default=str))
