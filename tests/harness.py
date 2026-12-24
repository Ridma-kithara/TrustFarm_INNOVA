"""Shared helpers for TrustFarm integration tests.

Stdlib only so the suite runs on the host without extra Python packages. Container-side
probes use the backend image's SQLAlchemy/Paho dependencies.
"""
from __future__ import annotations

import json
import os
import pathlib
import subprocess
import time
import urllib.error
import urllib.request
import uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent
API = os.environ.get("TF_API_URL", "http://localhost:8000")
TESTS = ROOT / "tests"


class Resp:
    def __init__(self, status: int, body, headers=None, raw: bytes = b""):
        self.status = status
        self.body = body
        self.headers = headers or {}
        self.raw = raw

    @property
    def ok(self):
        return 200 <= self.status < 300

    def __getitem__(self, key):
        return self.body[key]

    def get(self, key, default=None):
        return self.body.get(key, default) if isinstance(self.body, dict) else default

    def __repr__(self):
        return f"<Resp {self.status} {str(self.body)[:200]}>"


def _env_value(key: str, default: str = "") -> str:
    """Read a single key from .env without exposing the file or other secrets."""
    env_path = ROOT / ".env"
    if env_path.exists():
        for line in env_path.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                if k.strip() == key:
                    return v.strip().strip('"').strip("'")
    return default


def admin_credentials():
    return (_env_value("ADMIN_EMAIL", "admin@trustfarm.local"),
            _env_value("ADMIN_PASSWORD", "change-me-now"))


def call(method: str, path: str, body=None, token=None, headers=None, timeout=90, raw=False):
    h = {"Accept": "application/json"}
    if body is not None:
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = "Bearer " + token
    if headers:
        h.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body, default=str).encode()
    req = urllib.request.Request(API + path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw_bytes = r.read()
            code = r.status
            resp_headers = {k.lower(): v for k, v in r.headers.items()}
    except urllib.error.HTTPError as e:
        raw_bytes = e.read()
        code = e.code
        resp_headers = {k.lower(): v for k, v in e.headers.items()}
    if raw:
        return Resp(code, raw_bytes.decode(errors="replace"), resp_headers, raw_bytes)
    text = raw_bytes.decode(errors="replace")
    try:
        parsed = json.loads(text) if text else None
    except Exception:
        parsed = text
    return Resp(code, parsed, resp_headers, raw_bytes)


def expect(resp: Resp, status, label: str):
    allowed = status if isinstance(status, (tuple, list, set)) else (status,)
    if resp.status not in allowed:
        raise AssertionError(f"{label}: expected HTTP {sorted(allowed)}, got {resp.status}: {str(resp.body)[:600]}")
    return resp.body


def _owner_database_url() -> str:
    """Build the owner URL for test probes only.

    The runtime backend container intentionally no longer receives owner credentials;
    the harness injects MIGRATION_DATABASE_URL into the exec'd probe process so the
    compose runtime configuration stays least-privilege.
    """
    user = _env_value("POSTGRES_USER", "trustfarm")
    password = _env_value("POSTGRES_PASSWORD", "trustfarm")
    dbname = _env_value("POSTGRES_DB", "trustfarm")
    return f"postgresql+psycopg2://{user}:{password}@db:5432/{dbname}"


def _compose_exec_probe(script: str, arg: dict, timeout=120) -> dict:
    cmd = ["docker", "compose", "exec", "-T", "-e", "PYTHONPATH=/app",
           "-e", f"MIGRATION_DATABASE_URL={_owner_database_url()}",
           "backend", "python", "-", json.dumps(arg)]
    with open(TESTS / script, "rb") as f:
        proc = subprocess.run(cmd, cwd=str(ROOT), stdin=f, capture_output=True, timeout=timeout)
    out = proc.stdout.decode(errors="replace").strip()
    err = proc.stderr.decode(errors="replace").strip()
    if proc.returncode != 0:
        raise RuntimeError(f"{script} failed ({proc.returncode}): {err[-1200:]}\n{out[-800:]}")
    # The probe's last line is the JSON result; earlier lines may be log output.
    for line in reversed(out.splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                return json.loads(line)
            except Exception:
                pass
    raise RuntimeError(f"{script} produced no JSON result: {out[-800:]} {err[-400:]}")


def db(action_payload: dict, timeout=120) -> dict:
    return _compose_exec_probe("db_probe.py", action_payload, timeout=timeout)


def owner_exec(statements, continue_on_error=False, timeout=120):
    if isinstance(statements, (str, dict)):
        statements = [statements]
    if isinstance(statements, dict):
        statements = [statements]
    norm = [{"sql": s} if isinstance(s, str) else s for s in statements]
    return db({"action": "owner_exec", "statements": norm,
               "continue_on_error": continue_on_error}, timeout=timeout)


def rls_exec(steps, timeout=120):
    return db({"action": "rls_exec", "steps": steps}, timeout=timeout)


def cleanup_qa():
    return db({"action": "cleanup"}, timeout=180)


def mqtt_probe(cfg: dict, timeout=90) -> dict:
    return _compose_exec_probe("mqtt_probe.py", cfg, timeout=timeout)


def new_suffix() -> str:
    return (time.strftime("%y%m%d%H%M%S") + uuid.uuid4().hex[:4]).lower()


def login(email: str, password: str, org_id=None, mfa_code=None):
    payload = {"email": email, "password": password}
    if org_id is not None:
        payload["org_id"] = org_id
    if mfa_code is not None:
        payload["mfa_code"] = mfa_code
    return call("POST", "/auth/login", payload)


def wait_health(timeout=40):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            r = call("GET", "/health", timeout=3)
            if r.status == 200:
                return r.body
        except Exception:
            pass
        time.sleep(0.5)
    raise RuntimeError("Backend did not become healthy")


def admin_token(org_id=None):
    email, pw = admin_credentials()
    body = expect(login(email, pw, org_id=org_id), 200, "admin login")
    return body["token"], body
