"""TrustFarm API application entry point.

Modular monolith exposing versioned REST endpoints for web, mobile, IoT ingestion
and platform operations. Security is enforced server-side and in PostgreSQL RLS.
"""
from __future__ import annotations

import hmac
import logging
import re
import socket
import threading
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from sqlalchemy import func, select, text

from . import mqtt_client, push, realtime, runtime_metrics, security_scan
from .auth import hash_password
from .config import settings
from .db import SessionLocal, pool_stats, set_context
from .models import Membership, Organization, Subscription, User, Zone, ZoneProfile
from .routes_assistant import router as assistant_router
from .routes_auth import router as auth_router
from .routes_chat import router as chat_router
from .routes_core import router as core_router
from .routes_ops import router as ops_router

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
log = logging.getLogger("trustfarm.api")

APP_VERSION = "2.0.0"
STARTED_AT = time.time()

# Lightweight in-process metrics (no tenant identifiers or URLs with resource ids).
_metrics_lock = threading.Lock()
_metrics = {"requests_total": 0, "errors_5xx": 0, "errors_4xx": 0, "latency_ms_sum": 0.0,
            "by_route": {}}

# Auth endpoint abuse protection (defence in depth; PostgreSQL and account lockouts remain authoritative).
_rate_lock = threading.Lock()
_auth_hits: dict[str, list[float]] = {}
_RATE_PATHS = {
    "/auth/login": (max(1, settings.auth_rate_login_per_minute), 60.0),
    "/auth/password-reset/request": (max(1, settings.auth_rate_password_reset_per_minute), 60.0),
    "/auth/password-reset/confirm": (max(1, settings.auth_rate_password_reset_per_minute), 60.0),
    "/auth/password/change": (max(1, settings.auth_rate_login_per_minute), 60.0),
    "/auth/invitations/accept": (max(1, settings.auth_rate_invitations_per_minute), 60.0),
    "/auth/refresh": (max(1, settings.auth_rate_refresh_per_minute), 60.0),
    "/auth/mfa/verify": (max(1, settings.auth_rate_mfa_per_minute), 60.0),
    "/auth/mfa/disable": (max(1, settings.auth_rate_mfa_per_minute), 60.0),
    "/provisioning/claim": (max(1, settings.auth_rate_claim_per_minute), 60.0),
}
_MAX_RATE_KEYS = 10000


def _rate_limited(path: str, ip: str) -> Optional[int]:
    now = time.time()
    for suffix, (limit, window) in _RATE_PATHS.items():
        if path.endswith(suffix):
            key = f"{ip}:{suffix}"
            with _rate_lock:
                if len(_auth_hits) > _MAX_RATE_KEYS:
                    stale = [k for k, v in _auth_hits.items() if not v or now - v[-1] >= window]
                    for k in stale:
                        _auth_hits.pop(k, None)
                    if len(_auth_hits) > _MAX_RATE_KEYS:
                        # Fail safe under key-flood pressure instead of growing without bound.
                        _auth_hits.clear()
                hits = [t for t in _auth_hits.get(key, []) if now - t < window]
                if len(hits) >= limit:
                    _auth_hits[key] = hits
                    return int(max(1, window - (now - hits[0])))
                hits.append(now)
                _auth_hits[key] = hits
            return None
    return None


def seed_initial_data() -> None:
    """Ensure the seeded platform owner + demo customer owner exist. Idempotent."""
    with SessionLocal() as db:
        set_context(db, platform=True)
        platform_org = db.scalar(select(Organization).where(Organization.slug == "platform"))
        demo_org = db.scalar(select(Organization).where(Organization.slug == "demo-farm"))
        if not platform_org:
            raise RuntimeError("Database schema is not migrated: platform organisation is missing")
        if not settings.is_production and not demo_org:
            raise RuntimeError("Database schema is not migrated: demo organisation is missing")
        email = settings.admin_email.lower().strip()
        admin = db.scalar(select(User).where(User.email == email))
        if not admin:
            admin = User(email=email, name="Admin", role="admin", status="active",
                         password_hash=hash_password(settings.admin_password))
            db.add(admin)
            db.flush()
            log.info("Seeded initial administrator account")
        if not settings.is_production:
            # Development/local resets restore the demo account for convenience; in
            # production a deliberately disabled or re-roled account must stay that way.
            if admin.status != "active":
                admin.status = "active"
            if admin.role != "admin":
                admin.role = "admin"
        if not admin.name:
            admin.name = "Admin"

        targets = [(platform_org, "platform_owner")]
        if not settings.is_production and demo_org:
            targets.append((demo_org, "owner"))
        for org, role in targets:
            m = db.scalar(select(Membership).where(Membership.org_id == org.id, Membership.user_id == admin.id))
            if not m:
                db.add(Membership(org_id=org.id, user_id=admin.id, role=role, status="active",
                                  joined_at=datetime.now(timezone.utc)))
        if demo_org and not settings.is_production and not db.scalar(
                select(Subscription).where(Subscription.org_id == demo_org.id)):
            db.add(Subscription(org_id=demo_org.id, plan_code="pilot", status="trial",
                                entitlements={"max_farms": 5, "max_zones": 20, "max_members": 25,
                                              "max_devices": 50, "assistant_enabled": False}))
        # Ensure every active zone has at least one profile row even if added outside the API.
        for zone in db.scalars(select(Zone)).all():
            has_profile = db.scalar(select(ZoneProfile.id).where(ZoneProfile.zone_id == zone.id).limit(1))
            if not has_profile:
                db.add(ZoneProfile(org_id=zone.org_id, zone_id=zone.id,
                                   soil_thresholds={"high_below": 25, "medium_below": 35, "wilting": 20},
                                   irrigation_rules={"advisory_only": True}, model_profile="default-v1", version=1))
        db.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    import asyncio
    settings.validate_runtime_secrets()
    seed_initial_data()
    mqtt_client.start()
    realtime.hub.set_loop(asyncio.get_running_loop())
    push.start_worker()
    log.info("TrustFarm API started environment=%s version=%s", settings.environment, APP_VERSION)
    try:
        yield
    finally:
        await push.stop_worker()
        realtime.hub.close_all()
        mqtt_client.stop()


app = FastAPI(
    title="TrustFarm API",
    version=APP_VERSION,
    lifespan=lifespan,
    docs_url="/docs" if settings.enable_docs else None,
    redoc_url="/redoc" if settings.enable_docs else None,
    openapi_url="/openapi.json" if settings.enable_docs else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Org-Id", "X-Request-ID"],
    expose_headers=["X-Request-ID", "Retry-After"],
)


@app.middleware("http")
async def request_guard(request: Request, call_next):
    rid = (request.headers.get("x-request-id") or uuid.uuid4().hex)[:64]
    request.state.request_id = rid
    start = time.perf_counter()
    path = request.url.path
    client_ip = request.client.host if request.client else "unknown"

    def _harden(response):
        response.headers["X-Request-ID"] = rid
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "geolocation=(), microphone=(self), camera=(self)"
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
        if settings.is_production or request.url.scheme == "https" or forwarded_proto == "https":
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        if "Cache-Control" not in response.headers and not path.startswith(("/docs", "/openapi", "/redoc")):
            response.headers["Cache-Control"] = "no-store"
        return response

    retry_after = _rate_limited(path, client_ip)
    if retry_after is not None:
        response = JSONResponse(
            {"detail": "Too many requests. Please try again shortly.", "error": {"code": "rate_limited"},
             "request_id": rid},
            status_code=429, headers={"Retry-After": str(retry_after), "X-Request-ID": rid},
        )
        return _harden(response)
    try:
        response = await call_next(request)
    except Exception:  # pragma: no cover - safety net for unexpected middleware errors
        log.exception("Unhandled request error request_id=%s path=%s", rid, path)
        response = JSONResponse(
            {"detail": "Internal server error", "error": {"code": "internal_error"}, "request_id": rid},
            status_code=500,
        )
    _harden(response)
    duration_ms = (time.perf_counter() - start) * 1000.0
    route = request.scope.get("route")
    route_path = getattr(route, "path", None) or ("unmatched" if response.status_code in (404, 405) else "other")
    status_code = response.status_code
    with _metrics_lock:
        _metrics["requests_total"] += 1
        _metrics["latency_ms_sum"] += duration_ms
        if status_code >= 500:
            _metrics["errors_5xx"] += 1
        elif status_code >= 400:
            _metrics["errors_4xx"] += 1
        key = f"{request.method} {route_path} {status_code}"
        _metrics["by_route"][key] = _metrics["by_route"].get(key, 0) + 1
        if len(_metrics["by_route"]) > 500:
            # Bound cardinality even under hostile probing.
            _metrics["by_route"] = dict(list(_metrics["by_route"].items())[-300:])
    if path not in ("/health", "/ready", "/metrics"):
        log.info("request method=%s path=%s status=%s duration_ms=%.1f request_id=%s",
                 request.method, path, status_code, duration_ms, rid)
    return response


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    rid = getattr(request.state, "request_id", None)
    detail = exc.detail
    headers = dict(exc.headers or {})
    if rid:
        headers.setdefault("X-Request-ID", rid)
    return JSONResponse(
        {"detail": detail, "error": {"code": f"http_{exc.status_code}", "message": str(detail)},
         "request_id": rid},
        status_code=exc.status_code, headers=headers,
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    rid = getattr(request.state, "request_id", None)
    # Return field locations/messages without echoing the submitted values.
    errors = [{"loc": list(e.get("loc", [])), "msg": e.get("msg", "Invalid value"), "type": e.get("type")}
              for e in exc.errors()]
    return JSONResponse(
        {"detail": "Request validation failed", "errors": errors,
         "error": {"code": "validation_error", "message": "Request validation failed"},
         "request_id": rid},
        status_code=422,
    )


# Register all modules under the canonical /api/v1 prefix, the proxy-friendly /v1
# prefix (nginx strips /api/) and the legacy root paths required by existing clients.
for _prefix in ("/api/v1", "/v1", ""):
    app.include_router(auth_router, prefix=_prefix)
    app.include_router(core_router, prefix=_prefix)
    app.include_router(ops_router, prefix=_prefix)
    app.include_router(assistant_router, prefix=_prefix)
    app.include_router(chat_router, prefix=_prefix)


@app.get("/health")
def health():
    return {
        "ok": True, "service": "trustfarm-api", "version": APP_VERSION,
        "environment": settings.environment, "time": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/ready")
def ready():
    checks: dict[str, object] = {}
    ok = True
    try:
        with SessionLocal() as db:
            set_context(db, platform=True)
            db.execute(text("SELECT 1"))
            migrated = bool(db.scalar(text("SELECT to_regclass('public.schema_migrations') IS NOT NULL")))
            checks["database"] = {"ok": migrated}
            if not migrated:
                ok = False
    except Exception as exc:
        ok = False
        checks["database"] = {"ok": False, "detail": type(exc).__name__}
    from . import broker_admin
    broker = broker_admin.broker_health()
    if settings.mqtt_enabled:
        checks["mqtt_broker"] = {"ok": bool(broker.get("ok")), "enabled": True}
        if not broker.get("ok"):
            ok = False
    else:
        checks["mqtt_broker"] = {"ok": True, "enabled": False}
    if settings.clamav_enabled:
        sig = security_scan.signature_status()
        try:
            with socket.create_connection((settings.clamav_host, settings.clamav_port), timeout=2.0):
                pass
            scanner_ok = bool(sig.get("ok"))
            checks["malware_scanner"] = {
                "ok": scanner_ok, "enabled": True, "engine": "clamav",
                "reachable": True, "signatures_ok": bool(sig.get("ok")),
                "signature_database": sig.get("database"),
                "signature_age_seconds": sig.get("age_seconds"),
                "signature_max_age_seconds": sig.get("max_age_seconds"),
                "signature_detail": sig.get("detail"),
            }
            if not scanner_ok:
                ok = False
        except OSError as exc:
            sig = security_scan.signature_status()
            checks["malware_scanner"] = {
                "ok": False, "enabled": True, "engine": "clamav", "reachable": False,
                "signatures_ok": bool(sig.get("ok")), "signature_database": sig.get("database"),
                "signature_age_seconds": sig.get("age_seconds"),
                "signature_detail": sig.get("detail"),
                "detail": type(exc).__name__,
            }
            ok = False
        quarantine = security_scan.quarantine_status()
        checks["quarantine_storage"] = {
            "ok": bool(quarantine.get("ok")), "detail": quarantine.get("detail"),
            "files": quarantine.get("files"), "bytes": quarantine.get("bytes"),
            "free_bytes": quarantine.get("free_bytes"),
            "min_free_bytes": quarantine.get("min_free_bytes"),
        }
        if not quarantine.get("ok"):
            ok = False
    else:
        checks["malware_scanner"] = {"ok": True, "enabled": False, "engine": "none",
                                     "warning": "CLAMAV_ENABLED=false; unscanned media downloads are blocked"}
    media = security_scan.disk_status(
        settings.tf_media_dir, max(0, int(settings.media_min_free_mb)) * 1024 * 1024)
    checks["media_storage"] = {
        "ok": bool(media.get("ok")), "detail": media.get("detail"),
        "free_bytes": media.get("free_bytes"),
        "min_free_bytes": media.get("min_free_bytes"),
    }
    if not media.get("ok"):
        ok = False
    runtime = push.runtime_status()
    worker_ok = bool(runtime.get("worker_healthy"))
    checks["push_worker"] = {
        "ok": worker_ok, "enabled": bool(settings.push_worker_enabled),
        "running": bool(runtime.get("worker_running")),
        "stale": bool(runtime.get("stale")),
        "consecutive_errors": runtime.get("consecutive_errors"),
        "last_success_age_seconds": runtime.get("last_success_age_seconds"),
        "max_staleness_seconds": runtime.get("max_staleness_seconds"),
    }
    if not worker_ok:
        ok = False
    mqtt_runtime = mqtt_client.runtime_status()
    mqtt_client_ok = (not settings.mqtt_enabled) or bool(mqtt_runtime.get("connected"))
    checks["mqtt_client"] = {
        "ok": mqtt_client_ok, "enabled": bool(settings.mqtt_enabled),
        "connected": bool(mqtt_runtime.get("connected")),
        "queue_depth": mqtt_runtime.get("queue_depth"),
        "last_error": mqtt_runtime.get("last_error"),
    }
    if not mqtt_client_ok:
        ok = False
    return JSONResponse({"ok": ok, "checks": checks, "time": datetime.now(timezone.utc).isoformat()},
                        status_code=200 if ok else 503)


@app.get("/metrics")
def metrics(request: Request):
    # Prometheus text metrics expose route names/timings; in production require a bearer token.
    if settings.metrics_token:
        supplied = (request.headers.get("authorization") or "").strip()
        expected = f"Bearer {settings.metrics_token}"
        if not hmac.compare_digest(supplied, expected):
            raise HTTPException(status_code=401, detail="Metrics authorization required")
    elif settings.is_production:
        raise HTTPException(status_code=404, detail="Not found")
    with _metrics_lock:
        snapshot = {k: v for k, v in _metrics.items() if k != "by_route"}
        routes = dict(_metrics["by_route"])
    lines = [
        "# HELP trustfarm_requests_total Total HTTP requests processed",
        "# TYPE trustfarm_requests_total counter",
        f"trustfarm_requests_total {snapshot['requests_total']}",
        "trustfarm_errors_4xx_total " + str(snapshot["errors_4xx"]),
        "trustfarm_errors_5xx_total " + str(snapshot["errors_5xx"]),
        "trustfarm_latency_ms_sum " + f"{snapshot['latency_ms_sum']:.2f}",
        "trustfarm_uptime_seconds " + f"{time.time() - STARTED_AT:.0f}",
    ]
    # Process/pool/runtime observability. All labels are coarse and carry no tenant data.
    pool = pool_stats()
    for key in ("checked_out", "checked_in", "overflow", "size"):
        value = pool.get(key)
        if value is not None:
            lines.append(f"trustfarm_db_pool_{key} {int(value)}")
    push_status = push.runtime_status()
    lines.extend([
        f"trustfarm_push_worker_enabled {1 if push_status.get('worker_enabled') else 0}",
        f"trustfarm_push_worker_running {1 if push_status.get('worker_running') else 0}",
        f"trustfarm_push_worker_healthy {1 if push_status.get('worker_healthy') else 0}",
        f"trustfarm_push_worker_stale {1 if push_status.get('stale') else 0}",
        f"trustfarm_push_worker_consecutive_errors {int(push_status.get('consecutive_errors') or 0)}",
    ])
    if push_status.get("last_success_age_seconds") is not None:
        lines.append(f"trustfarm_push_worker_last_success_age_seconds {push_status['last_success_age_seconds']}")
    for status_name, count in sorted(push.delivery_status_counts().items()):
        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", status_name)
        lines.append(f'trustfarm_push_deliveries{{status="{safe}"}} {int(count)}')
    mqtt_status = mqtt_client.runtime_status()
    mqtt_reconnects = max(0, int(mqtt_status.get("reconnect_count") or 0))
    lines.extend([
        f"trustfarm_mqtt_connected {1 if mqtt_status.get('connected') else 0}",
        f"trustfarm_mqtt_reconnects_total {mqtt_reconnects}",
        f"trustfarm_mqtt_connect_total {int(mqtt_status.get('connect_count') or 0)}",
        f"trustfarm_mqtt_disconnects_total {int(mqtt_status.get('disconnect_count') or 0)}",
        f"trustfarm_mqtt_messages_total {int(mqtt_status.get('messages_received') or 0)}",
        f"trustfarm_mqtt_ingested_total {int(mqtt_status.get('ingested_count') or 0)}",
        f"trustfarm_mqtt_rejected_total {int(mqtt_status.get('rejected_count') or 0)}",
        f"trustfarm_mqtt_dropped_total {int(mqtt_status.get('dropped_count') or 0)}",
        f"trustfarm_mqtt_worker_errors_total {int(mqtt_status.get('worker_errors') or 0)}",
        f"trustfarm_mqtt_queue_depth {int(mqtt_status.get('queue_depth') or 0)}",
        f"trustfarm_mqtt_queue_capacity {int(mqtt_status.get('queue_capacity') or 0)}",
    ])
    ws_stats = realtime.hub.stats()
    lines.extend([
        f"trustfarm_ws_connections {int(ws_stats.get('connections') or 0)}",
        f"trustfarm_ws_online_users {int(ws_stats.get('online_users') or 0)}",
        f"trustfarm_ws_active_orgs {int(ws_stats.get('orgs') or 0)}",
    ])
    quarantine = security_scan.quarantine_status()
    lines.extend([
        f"trustfarm_quarantine_ok {1 if quarantine.get('ok') else 0}",
        f"trustfarm_quarantine_files {int(quarantine.get('files') or 0)}",
        f"trustfarm_quarantine_bytes {int(quarantine.get('bytes') or 0)}",
    ])
    if quarantine.get("free_bytes") is not None:
        lines.append(f"trustfarm_storage_free_bytes{{purpose=\"quarantine\"}} {int(quarantine['free_bytes'])}")
    media = security_scan.disk_status(
        settings.tf_media_dir, max(0, int(settings.media_min_free_mb)) * 1024 * 1024)
    lines.append(f"trustfarm_storage_ok{{purpose=\"media\"}} {1 if media.get('ok') else 0}")
    if media.get("free_bytes") is not None:
        lines.append(f"trustfarm_storage_free_bytes{{purpose=\"media\"}} {int(media['free_bytes'])}")
    signatures = security_scan.signature_status()
    lines.extend([
        f"trustfarm_clamav_signatures_available {1 if signatures.get('available') else 0}",
        f"trustfarm_clamav_signatures_stale {1 if signatures.get('stale') else 0}",
        f"trustfarm_clamav_signatures_ok {1 if signatures.get('ok') else 0}",
    ])
    if signatures.get("age_seconds") is not None:
        lines.append(f"trustfarm_clamav_signature_age_seconds {signatures['age_seconds']}")
    mem = runtime_metrics.memory_status()
    if mem.get("process_rss_bytes") is not None:
        lines.append(f"trustfarm_process_rss_bytes {int(mem['process_rss_bytes'])}")
    if mem.get("host_available_bytes") is not None:
        lines.append(f"trustfarm_host_memory_available_bytes {int(mem['host_available_bytes'])}")
    if mem.get("host_total_bytes") is not None:
        lines.append(f"trustfarm_host_memory_total_bytes {int(mem['host_total_bytes'])}")
    if mem.get("cgroup_usage_bytes") is not None:
        lines.append(f"trustfarm_cgroup_memory_usage_bytes {int(mem['cgroup_usage_bytes'])}")
    if mem.get("cgroup_limit_bytes") is not None:
        lines.append(f"trustfarm_cgroup_memory_limit_bytes {int(mem['cgroup_limit_bytes'])}")
    if mem.get("open_fds") is not None:
        lines.append(f"trustfarm_process_open_fds {int(mem['open_fds'])}")
    with _metrics_lock:
        for key, count in sorted(routes.items()):
            method, route_path, status = key.split(" ", 2) if key.count(" ") >= 2 else ("GET", key, "0")
            safe_route = re.sub(r"[^A-Za-z0-9_/{}.-]", "_", route_path)
            lines.append(f'trustfarm_route_requests_total{{method="{method}",route="{safe_route}",status="{status}"}} {count}')
    return PlainTextResponse("\n".join(lines) + "\n", media_type="text/plain; version=0.0.4")
