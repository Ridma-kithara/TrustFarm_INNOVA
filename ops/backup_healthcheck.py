#!/usr/bin/env python3
"""Verify freshness, structure, integrity and authentication of TrustFarm backups.

Designed for cron/CI/monitoring. Exit codes:
  0  health check passed (warnings may still be present unless --fail-on-warning)
  1  health check failed (missing/stale/corrupt/tampered/unsafe backup)
  2  usage/configuration error

The passphrase is never printed. Supply it with --passphrase-file or
TRUSTFARM_BACKUP_PASSPHRASE_FILE (0600). TRUSTFARM_BACKUP_PASSPHRASE is accepted for
compatibility with ops/backup.sh and copied to a 0600 temporary file which is removed
before exit. Without a passphrase, encrypted v2 backups still have their outer SHA-256
checksums and TFBK2 envelope structure verified, but manifest authentication and
--deep payload decryption are marked as not verified (warning, or failure with
--require-auth-key). Legacy v1 backups are verified for outer checksums only and are
always reported as unauthenticated; migrate them with ops/migrate_backup.sh.

Examples:
  python3 ops/backup_healthcheck.py
  python3 ops/backup_healthcheck.py --max-age-hours 24 --require-encryption
  TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/backup-pass \
      python3 ops/backup_healthcheck.py --require-encryption --require-auth-key --deep --json
  python3 ops/backup_healthcheck.py --backup-dir backups/trustfarm-20261225T101500Z
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import backup_crypto as bc  # noqa: E402

STAMP_FMT = "%Y%m%dT%H%M%SZ"
STAMP_RE = re.compile(r"^\d{8}T\d{6}Z$")
NAME_RE = re.compile(r"^trustfarm-(\d{8}T\d{6}Z)$")
SHA_LINE_RE = re.compile(r"^([0-9a-fA-F]{64})\s+\*?([^\r\n]+)$")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
FORBIDDEN_NAME_CHARS = ("/", "\\", "\x00")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _parse_created_at(raw: str) -> datetime:
    text = (raw or "").strip()
    if STAMP_RE.match(text):
        return datetime.strptime(text, STAMP_FMT).replace(tzinfo=timezone.utc)
    iso = text[:-1] + "+00:00" if text.endswith("Z") else text
    parsed = datetime.fromisoformat(iso)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _mode_is_private(path: Path) -> bool:
    try:
        mode = stat.S_IMODE(path.stat().st_mode)
    except OSError:
        return False
    return (mode & 0o077) == 0


def _check_permissions(backup_dir: Path, files: list[str], checks: list[dict], errors: list[str]) -> None:
    unsafe = []
    if not _mode_is_private(backup_dir):
        unsafe.append(backup_dir.name)
    for name in files:
        p = backup_dir / name
        if p.exists() and not _mode_is_private(p):
            unsafe.append(name)
    if unsafe:
        msg = "group/world accessible paths: " + ", ".join(sorted(set(unsafe)))
        checks.append({"name": "private_permissions", "ok": False, "detail": msg})
        errors.append(msg)
    else:
        checks.append({"name": "private_permissions", "ok": True})


def _parse_sha256sums(backup_dir: Path, expected_files: list[str],
                      checks: list[dict], errors: list[str]) -> dict[str, str]:
    path = backup_dir / "SHA256SUMS"
    if not path.is_file():
        msg = "SHA256SUMS is missing"
        checks.append({"name": "outer_checksums", "ok": False, "detail": msg})
        errors.append(msg)
        return {}
    entries: dict[str, str] = {}
    listed_ok = True
    for lineno, raw in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        match = SHA_LINE_RE.match(line)
        if not match:
            listed_ok = False
            errors.append(f"SHA256SUMS line {lineno} is malformed")
            continue
        digest, name = match.group(1).lower(), match.group(2).strip()
        if any(ch in name for ch in FORBIDDEN_NAME_CHARS) or name in (".", ".."):
            listed_ok = False
            errors.append(f"SHA256SUMS line {lineno} has an unsafe file name")
            continue
        if name in entries:
            listed_ok = False
            errors.append(f"SHA256SUMS lists {name} more than once")
            continue
        entries[name] = digest
    for required in expected_files:
        if required not in entries:
            listed_ok = False
            errors.append(f"SHA256SUMS does not list {required}")
    mismatch = False
    for name, digest in entries.items():
        p = backup_dir / name
        if not p.is_file():
            mismatch = True
            errors.append(f"listed file is missing: {name}")
            continue
        if sha256_file(p) != digest:
            mismatch = True
            errors.append(f"outer checksum mismatch: {name}")
    ok = listed_ok and not mismatch
    checks.append({"name": "outer_checksums", "ok": ok, "files_verified": len(entries)})
    return entries


def _validate_manifest_sections(manifest: dict, kind: str, backup_dir: Path,
                                entries: dict[str, str], checks: list[dict],
                                errors: list[str]) -> bool:
    before = len(errors)
    if not isinstance(manifest, dict):
        errors.append("manifest is not a JSON object")
        checks.append({"name": "manifest_schema", "ok": False})
        return False
    if manifest.get("project") != "TrustFarm INNOVA":
        errors.append("manifest project is not TrustFarm INNOVA")
    if kind == "v2":
        if manifest.get("format_version") != 2 or manifest.get("encrypted") is not True:
            errors.append("v2 manifest is missing format_version=2 / encrypted=true")
        enc = manifest.get("encryption")
        if not isinstance(enc, dict) or enc.get("envelope") != "TFBK2" \
                or enc.get("algorithm") != "AES-256-CBC" \
                or enc.get("kdf") != "PBKDF2-HMAC-SHA256" \
                or enc.get("mac") != "HMAC-SHA256" \
                or enc.get("encrypt_then_mac") is not True \
                or enc.get("manifest_encrypted") is not True:
            errors.append("v2 manifest encryption metadata is invalid")
        expected = (("database", "db.dump.enc"), ("media", "media.tar.gz.enc"))
    elif kind == "legacy_encrypted":
        if manifest.get("encrypted") is not True:
            errors.append("legacy encrypted manifest must have encrypted=true")
        expected = (("database", "db.dump.enc"), ("media", "media.tar.gz.enc"))
    else:
        if manifest.get("encrypted") is True:
            errors.append("plaintext manifest claims encrypted=true")
        expected = (("database", "db.dump"), ("media", "media.tar.gz"))
    for section, expected_name in expected:
        info = manifest.get(section)
        if not isinstance(info, dict):
            errors.append(f"manifest missing {section} section")
            continue
        if info.get("file") != expected_name:
            errors.append(f"manifest {section}.file must be {expected_name}")
        sha = info.get("sha256")
        if not isinstance(sha, str) or not SHA_RE.match(sha):
            errors.append(f"manifest {section}.sha256 is invalid")
        elif sha != entries.get(expected_name):
            errors.append(f"manifest {section}.sha256 does not match SHA256SUMS")
        plain_sha = info.get("plaintext_sha256")
        if not isinstance(plain_sha, str) or not SHA_RE.match(plain_sha):
            errors.append(f"manifest {section}.plaintext_sha256 is invalid")
        for field_name in ("bytes", "plaintext_bytes"):
            value = info.get(field_name)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                errors.append(f"manifest {section}.{field_name} is invalid")
        size = info.get("bytes")
        p = backup_dir / expected_name
        if isinstance(size, int) and not isinstance(size, bool) and p.is_file() and p.stat().st_size != size:
            errors.append(f"manifest {section}.bytes does not match file size")
    ok = len(errors) == before
    checks.append({"name": "manifest_schema", "ok": ok})
    return ok


def check_backup(backup_dir: Path, *, max_age_hours: float = 24.0,
                 require_encryption: bool = False, require_auth_key: bool = False,
                 deep: bool = False, passphrase_file: Optional[str] = None,
                 env_passphrase: Optional[str] = None,
                 now: Optional[datetime] = None) -> dict:
    """Verify a backup directory and return a machine-readable report."""
    now = now or datetime.now(timezone.utc)
    backup_dir = Path(backup_dir)
    checks: list[dict] = []
    errors: list[str] = []
    warnings: list[str] = []
    info: dict = {
        "backup_dir": str(backup_dir),
        "max_age_hours": max_age_hours,
        "backup_format": None,
        "encrypted": None,
        "authenticated_integrity": False,
        "created_at_utc": None,
        "age_hours": None,
        "manifest_authenticated": False,
        "payload_deep_verified": False,
        "offsite": None,
        "status": "failed",
    }

    if not backup_dir.is_dir():
        errors.append("backup directory does not exist")
        checks.append({"name": "directory", "ok": False})
        return {"ok": False, "checks": checks, "errors": errors, "warnings": warnings, **info}
    checks.append({"name": "directory", "ok": True})

    has_enc_manifest = (backup_dir / "manifest.json.enc").is_file()
    has_plain_manifest = (backup_dir / "manifest.json").is_file()
    if has_enc_manifest and has_plain_manifest:
        errors.append("ambiguous backup format: both manifest.json.enc and manifest.json exist")
        checks.append({"name": "manifest_presence", "ok": False})
        return {"ok": False, "checks": checks, "errors": errors, "warnings": warnings, **info}
    if not has_enc_manifest and not has_plain_manifest:
        errors.append("manifest.json.enc or manifest.json is missing")
        checks.append({"name": "manifest_presence", "ok": False})
        return {"ok": False, "checks": checks, "errors": errors, "warnings": warnings, **info}
    checks.append({"name": "manifest_presence", "ok": True})

    manifest: Optional[dict] = None
    kind: str
    if has_enc_manifest:
        kind = "v2"
        info["backup_format"] = "v2-tfbk2"
        info["encrypted"] = True
    else:
        try:
            manifest = json.loads((backup_dir / "manifest.json").read_text(encoding="utf-8"))
        except Exception as exc:
            errors.append(f"plaintext manifest is not valid JSON: {type(exc).__name__}")
            checks.append({"name": "manifest_schema", "ok": False})
            info["backup_format"] = "legacy-v1-invalid-manifest"
            info["encrypted"] = False
            return {"ok": False, "checks": checks, "errors": errors, "warnings": warnings, **info}
        if isinstance(manifest, dict) and manifest.get("encrypted") is True:
            kind = "legacy_encrypted"
            info["backup_format"] = "legacy-v1-encrypted"
            info["encrypted"] = True
        else:
            kind = "legacy_plaintext"
            info["backup_format"] = "legacy-v1-plaintext"
            info["encrypted"] = False

    if kind != "v2":
        warnings.append("legacy unauthenticated backup format (v1): outer SHA-256 checksums only; "
                        "migrate non-destructively with ops/migrate_backup.sh")
        if require_auth_key:
            errors.append("legacy backup has no authenticated MAC; migrate to v2 before enforcing authentication")
            checks.append({"name": "legacy_authenticated_integrity", "ok": False})
        else:
            checks.append({"name": "legacy_authenticated_integrity", "ok": None,
                           "detail": "legacy_unauthenticated"})

    errors_before = len(errors)
    if kind in ("v2", "legacy_encrypted"):
        leaks = [n for n in ("db.dump", "media.tar.gz") if (backup_dir / n).exists()]
        if leaks:
            errors.append("encrypted backup directory contains plaintext payloads: " + ", ".join(leaks))
        expected_payloads = ["db.dump.enc", "media.tar.gz.enc"]
        expected_outer = expected_payloads + (
            ["manifest.json.enc"] if kind == "v2" else ["manifest.json"])
    else:
        if require_encryption:
            errors.append("backup is legacy/plaintext and encryption is required")
        leaks = [n for n in ("db.dump.enc", "media.tar.gz.enc", "manifest.json.enc")
                 if (backup_dir / n).exists()]
        if leaks:
            errors.append("plaintext backup directory mixes encrypted files: " + ", ".join(leaks))
        expected_payloads = ["db.dump", "media.tar.gz"]
        expected_outer = expected_payloads
    checks.append({"name": "encryption_requirement", "ok": len(errors) == errors_before,
                   "encrypted": bool(info["encrypted"])})

    present_expected = [n for n in expected_outer if (backup_dir / n).is_file()]
    missing = [n for n in expected_outer if n not in present_expected]
    staging = [p.name for p in backup_dir.glob(".staging.*")]
    if missing:
        errors.append("required backup files missing: " + ", ".join(missing))
    if staging:
        errors.append("leftover staging entries: " + ", ".join(staging))
    checks.append({"name": "required_files", "ok": not missing and not staging})

    if kind == "v2":
        entries = _parse_sha256sums(backup_dir, expected_outer, checks, errors) if not missing else {}
    else:
        entries = _parse_sha256sums(backup_dir, expected_payloads, checks, errors) if not missing else {}
    _check_permissions(backup_dir, expected_outer + ["SHA256SUMS"], checks, errors)

    if kind == "v2":
        env_ok = True
        for name in expected_payloads + ["manifest.json.enc"]:
            p = backup_dir / name
            if not p.is_file():
                env_ok = False
                continue
            try:
                bc.inspect_file(str(p))
            except Exception as exc:
                env_ok = False
                errors.append(f"invalid TFBK2 envelope for {name}: {exc}")
        checks.append({"name": "envelope_structure", "ok": env_ok})

    with tempfile.TemporaryDirectory(prefix="tf-backup-health-") as td:
        tmpdir = Path(td)
        os.chmod(tmpdir, 0o700)
        resolved_pass = passphrase_file
        if env_passphrase is not None and not resolved_pass:
            tmp_pass = tmpdir / "passphrase"
            fd = os.open(str(tmp_pass), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as fh:
                fh.write(env_passphrase.encode("utf-8"))
            os.chmod(tmp_pass, 0o600)
            resolved_pass = str(tmp_pass)
        if resolved_pass:
            p = Path(resolved_pass)
            if not p.is_file():
                errors.append("passphrase file is missing")
                checks.append({"name": "passphrase_file", "ok": False})
                resolved_pass = None
            elif not _mode_is_private(p):
                errors.append("passphrase file permissions must be 0600 (not group/world accessible)")
                checks.append({"name": "passphrase_file", "ok": False})
                resolved_pass = None
            else:
                checks.append({"name": "passphrase_file", "ok": True})

        if kind == "v2":
            if resolved_pass:
                plain_manifest = tmpdir / "manifest.json"
                try:
                    bc.open_file(str(backup_dir / "manifest.json.enc"), str(plain_manifest), resolved_pass)
                    manifest = json.loads(plain_manifest.read_text(encoding="utf-8"))
                    info["manifest_authenticated"] = True
                    info["authenticated_integrity"] = True
                    checks.append({"name": "manifest_authentication", "ok": True})
                except Exception as exc:
                    errors.append(f"encrypted manifest failed authentication: {_safe_exc(exc)}")
                    checks.append({"name": "manifest_authentication", "ok": False})
            else:
                msg = "no passphrase supplied; encrypted manifest authentication not verified"
                if require_auth_key:
                    errors.append(msg)
                    checks.append({"name": "manifest_authentication", "ok": False})
                else:
                    warnings.append(msg)
                    checks.append({"name": "manifest_authentication", "ok": None,
                                   "detail": "no_passphrase"})

        if manifest is not None:
            _validate_manifest_sections(manifest, kind, backup_dir, entries, checks, errors)
            info["offsite"] = manifest.get("offsite")
            if manifest.get("offsite") == "not_configured":
                warnings.append("offsite backup upload is not configured")
            raw_created = manifest.get("created_at_utc")
            if isinstance(raw_created, str) and raw_created.strip():
                try:
                    info["created_at_utc"] = _parse_created_at(raw_created).isoformat().replace("+00:00", "Z")
                except Exception:
                    errors.append("manifest created_at_utc is invalid")
                    checks.append({"name": "freshness", "ok": False})
            elif kind != "v2" or resolved_pass:
                errors.append("manifest created_at_utc is missing")
                checks.append({"name": "freshness", "ok": False})

            if deep:
                if kind == "v2" and resolved_pass and not errors:
                    deep_ok = True
                    for section in ("database", "media"):
                        sec = (manifest or {}).get(section) or {}
                        fname = sec.get("file")
                        if not isinstance(fname, str) or fname not in expected_payloads:
                            deep_ok = False
                            errors.append(f"manifest {section}.file is invalid for deep verification")
                            continue
                        out = tmpdir / ("deep-" + section)
                        try:
                            bc.open_file(str(backup_dir / fname), str(out), resolved_pass)
                            actual_sha = sha256_file(out)
                            actual_bytes = out.stat().st_size
                            if actual_sha != sec.get("plaintext_sha256"):
                                deep_ok = False
                                errors.append(f"deep plaintext hash mismatch for {section}")
                            if actual_bytes != sec.get("plaintext_bytes"):
                                deep_ok = False
                                errors.append(f"deep plaintext size mismatch for {section}")
                        except Exception as exc:
                            deep_ok = False
                            errors.append(f"deep verification failed for {section}: {_safe_exc(exc)}")
                        finally:
                            out.unlink(missing_ok=True)
                    info["payload_deep_verified"] = deep_ok
                    checks.append({"name": "payload_deep_verification", "ok": deep_ok})
                elif kind != "v2":
                    warnings.append("deep payload verification is only available for authenticated v2 backups")
                    checks.append({"name": "payload_deep_verification", "ok": None,
                                   "detail": "legacy_format"})

        if kind == "v2" and deep and not resolved_pass and manifest is None:
            msg = "deep payload verification requested but no passphrase was supplied"
            if require_auth_key:
                errors.append(msg)
                checks.append({"name": "payload_deep_verification", "ok": False})
            else:
                warnings.append(msg)
                checks.append({"name": "payload_deep_verification", "ok": None,
                               "detail": "no_passphrase"})

        if not info["created_at_utc"] and not any(
                c["name"] == "freshness" and c["ok"] is False for c in checks):
            # Directory name stamp is a safe fallback when no manifest was decrypted.
            m = re.match(r"^trustfarm-(\d{8}T\d{6}Z)$", backup_dir.name)
            if m:
                created = _parse_created_at(m.group(1))
            else:
                created = datetime.fromtimestamp(backup_dir.stat().st_mtime, tz=timezone.utc)
            info["created_at_utc"] = created.isoformat().replace("+00:00", "Z")
            if kind == "v2":
                warnings.append("freshness derived from directory name/mtime because manifest was not decrypted")

        if info["created_at_utc"] and not any(
                c["name"] == "freshness" and c["ok"] is False for c in checks):
            try:
                created = _parse_created_at(info["created_at_utc"])
                age_seconds = (now - created).total_seconds()
                info["age_hours"] = round(age_seconds / 3600.0, 2)
                if age_seconds < -300:
                    errors.append("backup timestamp is in the future")
                    checks.append({"name": "freshness", "ok": False})
                elif age_seconds > max_age_hours * 3600.0:
                    errors.append(f"backup is stale ({info['age_hours']}h > {max_age_hours}h)")
                    checks.append({"name": "freshness", "ok": False})
                else:
                    checks.append({"name": "freshness", "ok": True})
            except Exception as exc:
                errors.append(f"freshness check failed: {type(exc).__name__}")
                checks.append({"name": "freshness", "ok": False})

    ok = not errors
    result = {"ok": ok, "checks": checks, "errors": errors, "warnings": warnings, **info}
    if not ok:
        result["status"] = "failed"
    elif warnings:
        result["status"] = "ok_with_warnings"
    else:
        result["status"] = "ok"
    return result


def _safe_exc(exc: Exception) -> str:
    """Return a bounded error description without leaking passphrases or file contents."""
    text = str(exc).replace("\n", " ").strip()
    return f"{type(exc).__name__}: {text[:200]}" if text else type(exc).__name__


def find_latest_backup(root: Path) -> Optional[Path]:
    if not root.is_dir():
        return None
    candidates = [p for p in root.iterdir() if p.is_dir() and NAME_RE.match(p.name)]
    if not candidates:
        return None
    candidates.sort(key=lambda p: (p.name, p.stat().st_mtime), reverse=True)
    return candidates[0]


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Verify TrustFarm backup freshness and integrity")
    parser.add_argument("root", nargs="?", default=str(ROOT / "backups"),
                        help="backup root directory (default: <repo>/backups)")
    parser.add_argument("--backup-dir", help="verify this explicit backup directory instead of the latest")
    parser.add_argument("--max-age-hours", type=float, default=24.0,
                        help="maximum allowed age in hours (default: 24)")
    parser.add_argument("--require-encryption", action="store_true",
                        help="fail when the backup is plaintext/legacy plaintext")
    parser.add_argument("--require-auth-key", action="store_true",
                        help="fail when authenticated integrity cannot be verified")
    parser.add_argument("--deep", action="store_true",
                        help="decrypt v2 payloads and verify plaintext hashes (requires passphrase)")
    parser.add_argument("--fail-on-warning", action="store_true",
                        help="treat warnings as failures")
    parser.add_argument("--passphrase-file",
                        help="0600 passphrase file (default env TRUSTFARM_BACKUP_PASSPHRASE_FILE)")
    parser.add_argument("--json", action="store_true", help="emit JSON report")
    args = parser.parse_args(argv)
    if args.max_age_hours <= 0:
        print("backup_healthcheck: --max-age-hours must be > 0", file=sys.stderr)
        return 2

    root = Path(args.root)
    backup_dir = Path(args.backup_dir) if args.backup_dir else find_latest_backup(root)
    if backup_dir is None:
        report = {"ok": False, "status": "failed", "backup_root": str(root),
                  "checks": [{"name": "backup_discovery", "ok": False}],
                  "errors": ["no trustfarm-* backup directory found"], "warnings": []}
    else:
        resolved_pass = args.passphrase_file or os.environ.get("TRUSTFARM_BACKUP_PASSPHRASE_FILE")
        env_pass = None if resolved_pass else os.environ.get("TRUSTFARM_BACKUP_PASSPHRASE")
        report = check_backup(
            backup_dir,
            max_age_hours=args.max_age_hours,
            require_encryption=args.require_encryption,
            require_auth_key=args.require_auth_key,
            deep=args.deep,
            passphrase_file=resolved_pass,
            env_passphrase=env_pass,
        )
        report["backup_root"] = str(root)
        if args.fail_on_warning and report.get("warnings"):
            report["ok"] = False
            report["status"] = "failed"
            report.setdefault("errors", []).append("warnings treated as failures (--fail-on-warning)")

    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        state = "OK" if report.get("ok") else "FAILED"
        print(f"backup health: {state} ({report.get('status', 'unknown')})")
        if report.get("backup_dir"):
            print(f"  backup: {report['backup_dir']}")
            print(f"  format: {report.get('backup_format')} encrypted={report.get('encrypted')} "
                  f"age_hours={report.get('age_hours')} authenticated={report.get('manifest_authenticated')} "
                  f"deep_verified={report.get('payload_deep_verified')}")
        for err in report.get("errors", []):
            print(f"  ERROR: {err}")
        for warn in report.get("warnings", []):
            print(f"  WARNING: {warn}")
        for check in report.get("checks", []):
            if check.get("ok") is True:
                continue
            mark = "FAIL" if check.get("ok") is False else "WARN"
            print(f"  {mark}: {check.get('name')}" + (f" ({check['detail']})" if check.get("detail") else ""))
    return 0 if report.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
