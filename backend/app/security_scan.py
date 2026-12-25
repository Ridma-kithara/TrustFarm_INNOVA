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
import socket
import struct
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from .config import settings

log = logging.getLogger("trustfarm.security_scan")

_MAX_SCAN_RESPONSE = 4096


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
    """Persist infected bytes in the private quarantine directory; return storage key."""
    key = f"{uuid.uuid4().hex}.quarantine"
    root = quarantine_root()
    root.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(root, 0o700)
    except OSError:
        pass
    target = root / key
    target.write_bytes(data)
    try:
        os.chmod(target, 0o600)
    except OSError:
        pass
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
