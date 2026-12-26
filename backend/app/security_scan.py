"""ClamAV INSTREAM adapter and quarantine helpers for uploaded chat media.

Security posture:
- Uploaded bytes are held in memory, scanned by clamd (INSTREAM) before they are
  written to the served media volume, and rejected on detection or scanner error
  when fail-closed is active.
- Infected bytes are written to a private quarantine directory (never served) and
  recorded in ``upload_quarantine`` for audited operator follow-up.
- Attachment download routes refuse anything whose ``scan_status != 'clean'``
  when ``CLAMAV_REQUIRE_CLEAN_DOWNLOAD`` is enabled (default). An unscanned,
  pending, failed or infected file is therefore never treated as trusted.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import socket
import struct
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from .config import settings

log = logging.getLogger("trustfarm.security_scan")

_MAX_SCAN_RESPONSE = 4096
_STATUS_CACHE_TTL = 5.0
_status_cache: dict[str, tuple[float, dict]] = {}
_status_lock = threading.Lock()


class QuarantineError(RuntimeError):
    """Raised when malicious bytes cannot be safely persisted to quarantine."""


def clear_status_cache() -> None:
    with _status_lock:
        _status_cache.clear()


def _cached_status(key: str, builder) -> dict:
    now = time.monotonic()
    with _status_lock:
        entry = _status_cache.get(key)
        if entry and now - entry[0] < _STATUS_CACHE_TTL:
            return dict(entry[1])
    value = builder()
    with _status_lock:
        _status_cache[key] = (now, dict(value))
    return value


def _nearest_existing_path(path: Path) -> Path:
    current = path
    while not current.exists() and current != current.parent:
        current = current.parent
    return current


def disk_status(path_str: str, min_free_bytes: int = 0) -> dict:
    """Disk capacity/writability status for a data directory (no file enumeration)."""
    path = Path(path_str)
    anchor = _nearest_existing_path(path)
    out: dict = {
        "path": str(path), "exists": path.exists(),
        "writable": os.access(anchor, os.W_OK) if anchor.exists() else False,
        "free_bytes": None, "total_bytes": None, "min_free_bytes": int(min_free_bytes),
        "ok": True, "detail": None,
    }
    try:
        usage = shutil.disk_usage(anchor)
        out["free_bytes"] = int(usage.free)
        out["total_bytes"] = int(usage.total)
    except OSError as exc:
        out.update(ok=False, detail=f"statvfs_failed:{type(exc).__name__}")
        return out
    if not out["writable"]:
        out.update(ok=False, detail="path_not_writable")
    elif min_free_bytes and out["free_bytes"] < min_free_bytes:
        out.update(ok=False, detail="free_space_below_threshold")
    return out


def signature_status() -> dict:
    """ClamAV signature freshness from the read-only clamavdata mount."""
    def build() -> dict:
        max_age = max(1.0, float(settings.clamav_signature_max_age_hours)) * 3600.0
        root = Path(settings.clamav_db_dir)
        now = time.time()
        out: dict = {
            "ok": True, "checked": bool(settings.clamav_signature_check_enabled),
            "directory": str(root), "available": False, "database": None,
            "age_seconds": None, "max_age_seconds": int(max_age),
            "stale": False, "freshclam_age_seconds": None, "detail": None,
        }
        if not settings.clamav_signature_check_enabled:
            out["detail"] = "check_disabled"
            return out
        if not root.is_dir():
            out.update(ok=not settings.clamav_enabled, available=False,
                       detail="signature_dir_unavailable")
            return out
        candidates = [
            root / name for name in ("daily.cld", "daily.cvd", "main.cvd", "bytecode.cvd")
            if (root / name).is_file()
        ]
        if not candidates:
            out.update(ok=not settings.clamav_enabled, detail="signatures_missing")
            return out
        newest = max(candidates, key=lambda p: p.stat().st_mtime)
        age = max(0.0, now - newest.stat().st_mtime)
        stale = age > max_age
        out.update(
            available=True, database=newest.name, age_seconds=round(age, 1),
            stale=stale, ok=(not stale) or (not settings.clamav_enabled),
        )
        if stale:
            out["detail"] = "signatures_stale"
        freshclam = root / "freshclam.dat"
        if freshclam.is_file():
            out["freshclam_age_seconds"] = round(max(0.0, now - freshclam.stat().st_mtime), 1)
        return out
    return _cached_status("signatures", build)


def quarantine_status() -> dict:
    """Quarantine directory capacity/permission checks for health and metrics."""
    def build() -> dict:
        root = quarantine_root()
        min_free = max(0, int(settings.quarantine_min_free_mb)) * 1024 * 1024
        max_bytes = max(0, int(settings.quarantine_max_bytes))
        out: dict = {
            "ok": True, "path": str(root), "exists": root.is_dir(),
            "writable": False, "files": 0, "bytes": 0,
            "free_bytes": None, "total_bytes": None,
            "min_free_bytes": min_free, "max_bytes": max_bytes, "detail": None,
        }
        anchor = _nearest_existing_path(root)
        try:
            usage = shutil.disk_usage(anchor)
            out["free_bytes"] = int(usage.free)
            out["total_bytes"] = int(usage.total)
        except OSError as exc:
            out.update(ok=False, detail=f"statvfs_failed:{type(exc).__name__}")
            return out
        target = root if root.is_dir() else anchor
        out["writable"] = os.access(target, os.W_OK)
        if root.is_dir():
            try:
                with os.scandir(root) as entries:
                    for entry in entries:
                        if entry.name.endswith(".quarantine") and entry.is_file(follow_symlinks=False):
                            try:
                                out["bytes"] += int(entry.stat(follow_symlinks=False).st_size)
                                out["files"] += 1
                            except OSError:
                                continue
            except OSError as exc:
                out.update(ok=False, detail=f"quarantine_list_failed:{type(exc).__name__}")
                return out
        if not out["writable"]:
            out.update(ok=False, detail="quarantine_not_writable")
        elif out["free_bytes"] < min_free:
            out.update(ok=False, detail="quarantine_free_space_below_threshold")
        elif max_bytes and out["bytes"] > max_bytes:
            out.update(ok=False, detail="quarantine_capacity_exceeded")
        return out
    return _cached_status("quarantine", build)


@dataclass(frozen=True)
class ScanResult:
    status: str  # clean | infected | error | unscanned
    signature: Optional[str] = None
    detail: Optional[str] = None
    engine: str = "clamav"
    raw: str = ""


def _safe_text(value: str, limit: int = 300) -> str:
    return re.sub(r"[\x00-\x1f\x7f]+", " ", value or "").strip()[:limit]


def parse_clamd_response(raw: bytes) -> ScanResult:
    text = _safe_text(raw.decode("utf-8", errors="replace"))
    # clamd INSTREAM replies: "stream: OK" or "stream: <signature> FOUND" or "... ERROR".
    if re.search(r":\s*OK\s*$", text, re.IGNORECASE):
        return ScanResult(status="clean", engine="clamav", raw=text)
    found = re.search(r":\s*(.+?)\s+FOUND\s*$", text, re.IGNORECASE)
    if found:
        sig = _safe_text(found.group(1), 200) or "Malware detected"
        return ScanResult(status="infected", signature=sig, detail="signature_match", engine="clamav", raw=text)
    if "ERROR" in text.upper() or not text:
        return ScanResult(status="error", detail="clamd_error", engine="clamav", raw=text)
    return ScanResult(status="error", detail="unrecognized_clamd_response", engine="clamav", raw=text)


class ClamAVClient:
    def __init__(self, host: str, port: int, timeout: float = 20.0):
        self.host = host
        self.port = int(port)
        self.timeout = float(timeout)

    def scan_stream(self, data: bytes) -> ScanResult:
        """Send bytes to clamd using the INSTREAM protocol and parse the verdict."""
        chunks: list[bytes] = []
        total = 0
        try:
            with socket.create_connection((self.host, self.port), timeout=self.timeout) as sock:
                sock.settimeout(self.timeout)
                sock.sendall(b"zINSTREAM\x00")
                view = memoryview(data)
                step = 64 * 1024
                for i in range(0, len(view), step):
                    part = view[i:i + step]
                    sock.sendall(struct.pack("!I", len(part)))
                    sock.sendall(part)
                sock.sendall(struct.pack("!I", 0))
                while total < _MAX_SCAN_RESPONSE:
                    block = sock.recv(1024)
                    if not block:
                        break
                    chunks.append(block)
                    total += len(block)
                    if b"\x00" in block or b"\n" in block:
                        break
        except (OSError, socket.timeout) as exc:
            return ScanResult(status="error", detail=f"clamd_unreachable:{type(exc).__name__}", engine="clamav")
        if not chunks:
            return ScanResult(status="error", detail="clamd_empty_response", engine="clamav")
        raw = b"".join(chunks).split(b"\x00", 1)[0][:_MAX_SCAN_RESPONSE]
        return parse_clamd_response(raw)


def get_scanner() -> Optional[ClamAVClient]:
    if not settings.clamav_enabled:
        return None
    return ClamAVClient(settings.clamav_host, settings.clamav_port, settings.clamav_timeout_seconds)


def scan_upload(data: bytes) -> ScanResult:
    scanner = get_scanner()
    if scanner is None:
        return ScanResult(status="unscanned", detail="scanner_disabled", engine="none")
    result = scanner.scan_stream(data)
    log.info("media scan status=%s engine=%s detail=%s", result.status, result.engine,
             result.detail or ("signature" if result.signature else "ok"))
    return result


def quarantine_root() -> Path:
    return Path(settings.quarantine_dir)


def quarantine_bytes(data: bytes) -> str:
    """Persist infected bytes in the private quarantine directory; return storage key.

    Fails closed with QuarantineError when the directory is unavailable, below the
    configured free-space reserve, or would exceed quarantine_max_bytes.
    """
    key = f"{uuid.uuid4().hex}.quarantine"
    root = quarantine_root()
    cache_key = "quarantine_direct"
    with _status_lock:
        _status_cache.pop(cache_key, None)
    min_free = max(0, int(settings.quarantine_min_free_mb)) * 1024 * 1024
    max_bytes = max(0, int(settings.quarantine_max_bytes))
    anchor = _nearest_existing_path(root.parent)
    try:
        usage = shutil.disk_usage(anchor)
    except OSError as exc:
        raise QuarantineError(f"quarantine_statvfs_failed:{type(exc).__name__}") from exc
    used = 0
    if root.is_dir():
        try:
            with os.scandir(root) as entries:
                for entry in entries:
                    if entry.name.endswith(".quarantine") and entry.is_file(follow_symlinks=False):
                        used += int(entry.stat(follow_symlinks=False).st_size)
        except OSError as exc:
            raise QuarantineError(f"quarantine_list_failed:{type(exc).__name__}") from exc
    if max_bytes and used + len(data) > max_bytes:
        raise QuarantineError("quarantine_capacity_exceeded")
    if usage.free < len(data) + min_free:
        raise QuarantineError("quarantine_free_space_below_threshold")
    try:
        root.mkdir(parents=True, exist_ok=True)
        os.chmod(root, 0o700)
        target = root / key
        target.write_bytes(data)
        os.chmod(target, 0o600)
    except OSError as exc:
        raise QuarantineError(f"quarantine_write_failed:{type(exc).__name__}") from exc
    with _status_lock:
        _status_cache.pop("quarantine", None)
    return key


def remove_quarantined_file(storage_key: str) -> None:
    if not re.fullmatch(r"[a-f0-9]{32}\.quarantine", storage_key or ""):
        return
    try:
        (quarantine_root() / storage_key).unlink(missing_ok=True)
    except OSError:
        log.warning("Could not remove quarantined file")


def audit_scan_metadata(result: ScanResult) -> dict:
    return {
        "scan_status": result.status,
        "scan_engine": result.engine,
        "scan_detail": _safe_text(result.detail or ("signature:" + result.signature if result.signature else ""), 200),
        "scanned_at": datetime.now(timezone.utc).isoformat(),
    }
