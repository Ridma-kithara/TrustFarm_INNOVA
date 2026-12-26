#!/usr/bin/env python3
"""Tests for ops/healthcheck.sh using a mock /ready server and a sealed v2 backup.

Stdlib + openssl only; no Docker or live service required.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OPS = ROOT / "ops"
sys.path.insert(0, str(OPS))

import backup_crypto as bc  # noqa: E402

PASSPHRASE = "correct horse battery staple passphrase"
WRONG_PASSPHRASE = "incorrect horse battery staple passphrase"
ITER = bc.MIN_ITERATIONS


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class _ReadyHandler(BaseHTTPRequestHandler):
    mode = "healthy"

    def do_GET(self):  # noqa: N802
        if self.path != "/ready":
            self.send_response(404)
            self.end_headers()
            return
        if self.mode == "healthy":
            code = 200
            payload = {
                "ok": True,
                "checks": {
                    "database": {"ok": True},
                    "mqtt_broker": {"ok": True, "enabled": True},
                    "malware_scanner": {"ok": True, "reachable": True, "signatures_ok": True},
                    "quarantine_storage": {"ok": True},
                    "media_storage": {"ok": True},
                    "push_worker": {"ok": True},
                    "mqtt_client": {"ok": True},
                },
            }
        else:
            code = 503
            payload = {
                "ok": False,
                "checks": {
                    "database": {"ok": True},
                    "malware_scanner": {"ok": False, "detail": "signatures_stale"},
                    "push_worker": {"ok": True},
                },
            }
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):  # silence test output
        return


class HealthcheckCliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="tf-hc-cli-")
        self.root = Path(self.tmp.name)
        self.backup_root = self.root / "backups"
        self.backup_root.mkdir(mode=0o700)
        self.pass_file = self.root / "pass.txt"
        self.pass_file.write_text(PASSPHRASE + "\n")
        os.chmod(self.pass_file, 0o600)
        self.wrong_pass = self.root / "wrong.txt"
        self.wrong_pass.write_text(WRONG_PASSPHRASE + "\n")
        os.chmod(self.wrong_pass, 0o600)
        _ReadyHandler.mode = "healthy"
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _ReadyHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.ready_url = f"http://127.0.0.1:{self.server.server_address[1]}/ready"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.tmp.cleanup()

    def _sealed(self, d: Path, plain: bytes, out_name: str, tmp_name: str,
                pass_file: Path | None = None) -> dict:
        tmp = d / tmp_name
        tmp.write_bytes(plain)
        os.chmod(tmp, 0o600)
        bc.seal_file(str(tmp), str(d / out_name), str(pass_file or self.pass_file), ITER)
        tmp.unlink()
        out = d / out_name
        os.chmod(out, 0o600)
        return {
            "file": out_name, "bytes": out.stat().st_size,
            "sha256": sha(out.read_bytes()), "plaintext_sha256": sha(plain),
            "plaintext_bytes": len(plain),
        }

    def make_v2_backup(self) -> Path:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        d = self.backup_root / f"trustfarm-{stamp}"
        d.mkdir(mode=0o700)
        os.chmod(d, 0o700)
        db_info = self._sealed(d, b"trustfarm database custom dump bytes " * 40, "db.dump.enc", ".db.tmp")
        media_info = self._sealed(d, b"media archive bytes " * 30, "media.tar.gz.enc", ".media.tmp")
        manifest = {
            "project": "TrustFarm INNOVA", "created_at_utc": stamp, "git_commit": "test",
            "format": "pg_dump custom + gzip media tar", "format_version": 2,
            "encrypted": True,
            "encryption": {
                "envelope": "TFBK2", "algorithm": "AES-256-CBC",
                "kdf": "PBKDF2-HMAC-SHA256", "iterations": ITER,
                "mac": "HMAC-SHA256", "encrypt_then_mac": True,
                "manifest_encrypted": True, "openssl_salt": True,
            },
            "database": db_info, "media": media_info,
            "migrations": ["001_platform.sql", "007_security_push_calls.sql"],
            "contains_customer_data": True, "offsite": "hook_configured",
        }
        mtmp = d / ".manifest.tmp"
        mtmp.write_text(json.dumps(manifest, indent=2) + "\n")
        os.chmod(mtmp, 0o600)
        bc.seal_file(str(mtmp), str(d / "manifest.json.enc"), str(self.pass_file), ITER)
        mtmp.unlink()
        os.chmod(d / "manifest.json.enc", 0o600)
        lines = []
        for name in ("db.dump.enc", "media.tar.gz.enc", "manifest.json.enc"):
            digest = sha((d / name).read_bytes())
            lines.append(f"{digest}  {name}")
        sums = d / "SHA256SUMS"
        sums.write_text("\n".join(lines) + "\n")
        os.chmod(sums, 0o600)
        return d

    def _run(self, *extra: str, ready_url: str | None = None) -> tuple[int, dict, str]:
        args = [
            str(OPS / "healthcheck.sh"),
            "--ready-url", ready_url or self.ready_url,
            "--backup-root", str(self.backup_root),
            "--disk-path", str(self.root),
            "--json",
        ]
        args.extend(extra)
        proc = subprocess.run(args, cwd=str(ROOT), capture_output=True, text=True, timeout=45)
        output = proc.stdout.strip()
        try:
            parsed = json.loads(output)
        except Exception as exc:
            self.fail(f"healthcheck did not emit JSON (rc={proc.returncode}): {exc}; "
                      f"stdout={proc.stdout[-1000:]} stderr={proc.stderr[-1000:]}")
        return proc.returncode, parsed, proc.stdout + "\n" + proc.stderr

    @staticmethod
    def _component(report: dict, name: str) -> dict:
        return next(c for c in report["components"] if c["name"] == name)

    def test_healthy_ready_disk_and_authenticated_deep_backup(self):
        self.make_v2_backup()
        rc, report, output = self._run(
            "--require-backup", "--require-encryption", "--require-auth-key", "--deep-backup",
            "--backup-passphrase-file", str(self.pass_file),
        )
        self.assertEqual(rc, 0, output)
        self.assertTrue(report["ok"])
        self.assertEqual(report["failures"], 0)
        self.assertEqual(report["warnings"], 0)
        self.assertEqual({c["name"]: c["status"] for c in report["components"]},
                         {"readiness": "ok", "backup": "ok", "disk": "ok"})
        backup = self._component(report, "backup")
        self.assertTrue(backup["ok"])
        self.assertEqual(backup["backup_format"], "v2-tfbk2")
        self.assertTrue(backup["manifest_authenticated"])
        self.assertTrue(backup["payload_deep_verified"])
        self.assertNotIn(PASSPHRASE, output)
        self.assertNotIn(PASSPHRASE, json.dumps(backup))

    def test_unhealthy_readiness_fails_closed(self):
        self.make_v2_backup()
        _ReadyHandler.mode = "unhealthy"
        rc, report, output = self._run(
            "--require-backup", "--backup-passphrase-file", str(self.pass_file), "--deep-backup",
        )
        self.assertEqual(rc, 1, output)
        self.assertFalse(report["ok"])
        readiness = self._component(report, "readiness")
        self.assertEqual(readiness["status"], "fail")
        self.assertIn("malware_scanner", readiness["failed_checks"])
        self.assertEqual(self._component(report, "backup")["status"], "ok")

    def test_wrong_passphrase_fails_backup_check(self):
        self.make_v2_backup()
        rc, report, output = self._run(
            "--require-backup", "--require-encryption", "--require-auth-key", "--deep-backup",
            "--backup-passphrase-file", str(self.wrong_pass),
        )
        self.assertEqual(rc, 1, output)
        self.assertFalse(report["ok"])
        backup = self._component(report, "backup")
        self.assertEqual(backup["status"], "fail")
        self.assertFalse(backup["ok"])
        self.assertTrue(any("authentication" in e or "passphrase" in e for e in backup.get("errors", [])),
                        backup)
        self.assertNotIn(WRONG_PASSPHRASE, output)
        self.assertNotIn(PASSPHRASE, output)

    def test_missing_backup_warns_unless_required(self):
        rc, report, output = self._run("--backup-passphrase-file", str(self.pass_file))
        self.assertEqual(rc, 0, output)
        self.assertTrue(report["ok"])
        self.assertEqual(report["warnings"], 1)
        backup = self._component(report, "backup")
        self.assertEqual(backup["status"], "warn")
        self.assertIn("no trustfarm-* backups found", backup["detail"])

        rc2, report2, output2 = self._run("--require-backup")
        self.assertEqual(rc2, 1, output2)
        self.assertFalse(report2["ok"])
        self.assertEqual(self._component(report2, "backup")["status"], "fail")

    def test_disk_threshold_and_strict_warning_gate(self):
        rc, report, output = self._run(
            "--skip-backup", "--skip-ready", "--min-free-mb", "999999999999",
        )
        self.assertEqual(rc, 1, output)
        self.assertFalse(report["ok"])
        self.assertEqual(self._component(report, "disk")["status"], "fail")
        self.assertEqual(self._component(report, "readiness")["status"], "skip")
        self.assertEqual(self._component(report, "backup")["status"], "skip")

        rc2, report2, output2 = self._run("--skip-ready", "--skip-disk", "--require-backup")
        self.assertEqual(rc2, 1, output2)
        self.assertFalse(report2["ok"])
        self.assertEqual(self._component(report2, "backup")["status"], "fail")

        rc3, report3, output3 = self._run("--skip-ready", "--skip-disk", "--fail-on-warning")
        self.assertEqual(rc3, 1, output3)
        self.assertFalse(report3["ok"])
        self.assertEqual(self._component(report3, "backup")["status"], "warn")
        self.assertEqual(report3["warnings"], 1)

    def test_invalid_arguments_exit_configuration_error(self):
        proc = subprocess.run([str(OPS / "healthcheck.sh"), "--max-age-hours", "0"],
                              cwd=str(ROOT), capture_output=True, text=True, timeout=20)
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        proc2 = subprocess.run([str(OPS / "healthcheck.sh"), "--unknown-flag"],
                               cwd=str(ROOT), capture_output=True, text=True, timeout=20)
        self.assertEqual(proc2.returncode, 2, proc2.stdout + proc2.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
