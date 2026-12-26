#!/usr/bin/env python3
"""Tests for ops/backup_healthcheck.py (stdlib + openssl only, no Docker)."""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ops"))

import backup_crypto as bc  # noqa: E402
import backup_healthcheck as bhc  # noqa: E402

ITER = bc.MIN_ITERATIONS


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class BackupHealthcheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="tf-bhc-test-")
        self.root = Path(self.tmp.name)
        self.pass_file = self.root / "pass.txt"
        self.pass_file.write_text("correct horse battery staple passphrase\n")
        os.chmod(self.pass_file, 0o600)
        self.wrong_pass = self.root / "wrong.txt"
        self.wrong_pass.write_text("incorrect horse battery staple phrase\n")
        os.chmod(self.wrong_pass, 0o600)
        self.now = datetime(2026, 12, 25, 12, 0, 0, tzinfo=timezone.utc)
        self.stamp = "20261225T110000Z"

    def tearDown(self):
        self.tmp.cleanup()

    def _base_dir(self, name: str | None = None, root: Path | None = None) -> Path:
        d = (root or self.root) / (name or f"trustfarm-{self.stamp}")
        d.mkdir(mode=0o700)
        os.chmod(d, 0o700)
        return d

    def _write_checksums(self, d: Path, names: list[str]):
        lines = []
        for name in names:
            digest = hashlib.sha256((d / name).read_bytes()).hexdigest()
            lines.append(f"{digest}  {name}")
        (d / "SHA256SUMS").write_text("\n".join(lines) + "\n")
        os.chmod(d / "SHA256SUMS", 0o600)

    def _sealed(self, d: Path, plain: bytes, out_name: str, tmp_name: str) -> dict:
        tmp = d / f".{tmp_name}"
        tmp.write_bytes(plain)
        os.chmod(tmp, 0o600)
        bc.seal_file(str(tmp), str(d / out_name), str(self.pass_file), ITER)
        tmp.unlink()
        return (d / out_name).stat().st_size and {
            "file": out_name, "bytes": (d / out_name).stat().st_size,
            "sha256": sha((d / out_name).read_bytes()),
            "plaintext_sha256": sha(plain), "plaintext_bytes": len(plain),
        }

    def make_v2(self, name: str | None = None, stamp: str | None = None,
                root: Path | None = None) -> Path:
        stamp = stamp or self.stamp
        d = self._base_dir(name, root=root)
        db = b"trustfarm database custom dump bytes " * 100
        media = b"media archive bytes " * 50
        db_info = self._sealed(d, db, "db.dump.enc", "db.tmp")
        media_info = self._sealed(d, media, "media.tar.gz.enc", "media.tmp")
        manifest = {
            "project": "TrustFarm INNOVA", "created_at_utc": stamp, "git_commit": "abc1234",
            "format": "pg_dump custom + gzip media tar", "format_version": 2,
            "encrypted": True,
            "encryption": {"envelope": "TFBK2", "algorithm": "AES-256-CBC",
                           "kdf": "PBKDF2-HMAC-SHA256", "iterations": ITER,
                           "mac": "HMAC-SHA256", "encrypt_then_mac": True,
                           "manifest_encrypted": True, "openssl_salt": True},
            "database": db_info, "media": media_info,
            "migrations": ["001_platform.sql", "007_security_push_calls.sql"],
            "contains_customer_data": True, "offsite": "hook_configured",
        }
        mtmp = d / ".manifest.tmp"
        mtmp.write_text(json.dumps(manifest, indent=2) + "\n")
        os.chmod(mtmp, 0o600)
        bc.seal_file(str(mtmp), str(d / "manifest.json.enc"), str(self.pass_file), ITER)
        mtmp.unlink()
        self._write_checksums(d, ["db.dump.enc", "media.tar.gz.enc", "manifest.json.enc"])
        for p in d.iterdir():
            os.chmod(p, 0o600)
        return d

    def make_legacy_plain(self, name: str | None = None) -> Path:
        d = self._base_dir(name or f"trustfarm-{self.stamp}")
        db = b"plain legacy database dump"
        media = b"plain legacy media"
        (d / "db.dump").write_bytes(db)
        (d / "media.tar.gz").write_bytes(media)
        manifest = {
            "project": "TrustFarm INNOVA", "created_at_utc": self.stamp, "git_commit": "abc",
            "format": "pg_dump custom + gzip media tar", "encrypted": False,
            "encryption": None,
            "database": {"file": "db.dump", "bytes": len(db), "sha256": sha(db),
                         "plaintext_sha256": sha(db), "plaintext_bytes": len(db)},
            "media": {"file": "media.tar.gz", "bytes": len(media), "sha256": sha(media),
                      "plaintext_sha256": sha(media), "plaintext_bytes": len(media)},
            "migrations": [], "contains_customer_data": True, "offsite": "not_configured",
        }
        (d / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        self._write_checksums(d, ["db.dump", "media.tar.gz"])
        for p in d.iterdir():
            os.chmod(p, 0o600)
        return d

    def make_legacy_encrypted(self, name: str | None = None) -> Path:
        d = self._base_dir(name or f"trustfarm-{self.stamp}")
        db = b"legacy encrypted database bytes"
        media = b"legacy encrypted media bytes"
        # Legacy v1 ciphertext is raw openssl output, not TFBK2; healthcheck only verifies outer checksums.
        (d / "db.dump.enc").write_bytes(b"Salted__" + b"x" * 64)
        (d / "media.tar.gz.enc").write_bytes(b"Salted__" + b"y" * 64)
        manifest = {
            "project": "TrustFarm INNOVA", "created_at_utc": self.stamp, "git_commit": "abc",
            "format": "pg_dump custom + gzip media tar", "encrypted": True,
            "encryption": {"algorithm": "AES-256-CBC", "kdf": "PBKDF2-HMAC-SHA256",
                           "iterations": 200000, "openssl_salt": True},
            "database": {"file": "db.dump.enc", "bytes": (d / "db.dump.enc").stat().st_size,
                         "sha256": sha((d / "db.dump.enc").read_bytes()),
                         "plaintext_sha256": sha(db), "plaintext_bytes": len(db)},
            "media": {"file": "media.tar.gz.enc", "bytes": (d / "media.tar.gz.enc").stat().st_size,
                      "sha256": sha((d / "media.tar.gz.enc").read_bytes()),
                      "plaintext_sha256": sha(media), "plaintext_bytes": len(media)},
            "migrations": [], "contains_customer_data": True, "offsite": "not_configured",
        }
        (d / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        self._write_checksums(d, ["db.dump.enc", "media.tar.gz.enc"])
        for p in d.iterdir():
            os.chmod(p, 0o600)
        return d

    def check(self, d, **kw):
        return bhc.check_backup(d, now=self.now, **kw)

    def test_v2_authenticated_deep_passes(self):
        d = self.make_v2()
        r = self.check(d, passphrase_file=str(self.pass_file), deep=True,
                       require_encryption=True, require_auth_key=True)
        self.assertTrue(r["ok"], r["errors"])
        self.assertEqual(r["status"], "ok")
        self.assertEqual(r["backup_format"], "v2-tfbk2")
        self.assertTrue(r["manifest_authenticated"])
        self.assertTrue(r["payload_deep_verified"])
        self.assertTrue(r["authenticated_integrity"])
        self.assertEqual(r["age_hours"], 1.0)
        self.assertEqual(r["errors"], [])

    def test_v2_without_key_warns_and_require_auth_key_fails(self):
        d = self.make_v2()
        clean_env = {k: v for k, v in os.environ.items()
                     if k not in ("TRUSTFARM_BACKUP_PASSPHRASE_FILE", "TRUSTFARM_BACKUP_PASSPHRASE")}
        with mock.patch.dict(os.environ, clean_env, clear=True):
            r = self.check(d)
        self.assertTrue(r["ok"], r["errors"])
        self.assertEqual(r["status"], "ok_with_warnings")
        self.assertFalse(r["manifest_authenticated"])
        self.assertTrue(any("manifest authentication not verified" in w for w in r["warnings"]))
        r2 = self.check(d, require_auth_key=True)
        self.assertFalse(r2["ok"])
        self.assertTrue(any("authentication not verified" in e for e in r2["errors"]))
        r3 = self.check(d, deep=True)
        self.assertTrue(r3["ok"])
        self.assertTrue(any("deep payload verification requested" in w for w in r3["warnings"]))

    def test_v2_wrong_passphrase_fails_closed(self):
        d = self.make_v2()
        r = self.check(d, passphrase_file=str(self.wrong_pass), require_auth_key=True)
        self.assertFalse(r["ok"])
        self.assertFalse(r["manifest_authenticated"])
        self.assertTrue(any("authentication failed" in e for e in r["errors"]))
        # No decrypted manifest plaintext is left behind in the backup directory.
        self.assertFalse((d / "manifest.json").exists())
        self.assertFalse(list(d.glob(".tfbk2-*")))

    def test_v2_tampering_missing_truncated_and_permissions(self):
        base = self.make_v2()
        # Tamper ciphertext and update outer checksums: deep verification/authentication catches it.
        d = self.make_v2("trustfarm-20261225T110001Z")
        data = bytearray((d / "db.dump.enc").read_bytes())
        data[-5] ^= 0x01
        (d / "db.dump.enc").write_bytes(bytes(data))
        self._write_checksums(d, ["db.dump.enc", "media.tar.gz.enc", "manifest.json.enc"])
        r = self.check(d, passphrase_file=str(self.pass_file), deep=True)
        self.assertFalse(r["ok"])
        self.assertTrue(any("does not match" in e for e in r["errors"]))

        # Attacker with the passphrase re-seals the manifest to match tampered ciphertext;
        # deep verification must still detect the payload HMAC failure.
        d_seal = self.make_v2("trustfarm-20261225T110005Z")
        data = bytearray((d_seal / "db.dump.enc").read_bytes())
        data[-5] ^= 0x01
        (d_seal / "db.dump.enc").write_bytes(bytes(data))
        plain_manifest = self.root / "reseal-manifest.json"
        bc.open_file(str(d_seal / "manifest.json.enc"), str(plain_manifest), str(self.pass_file))
        man = json.loads(plain_manifest.read_text())
        man["database"]["sha256"] = sha((d_seal / "db.dump.enc").read_bytes())
        man["database"]["bytes"] = (d_seal / "db.dump.enc").stat().st_size
        plain_manifest.write_text(json.dumps(man, indent=2) + "\n")
        os.chmod(plain_manifest, 0o600)
        bc.seal_file(str(plain_manifest), str(d_seal / "manifest.json.enc"), str(self.pass_file), ITER)
        plain_manifest.unlink()
        self._write_checksums(d_seal, ["db.dump.enc", "media.tar.gz.enc", "manifest.json.enc"])
        r = self.check(d_seal, passphrase_file=str(self.pass_file), deep=True)
        self.assertFalse(r["ok"])
        self.assertTrue(any("deep verification failed" in e or "authentication failed" in e
                            for e in r["errors"]))

        # Tamper outer checksum without changing ciphertext: outer checksum check fails even without key.
        d2 = self.make_v2("trustfarm-20261225T110002Z")
        sums = (d2 / "SHA256SUMS").read_text().replace(
            sha((d2 / "db.dump.enc").read_bytes()), "0" * 64)
        (d2 / "SHA256SUMS").write_text(sums)
        r = self.check(d2)
        self.assertFalse(r["ok"])
        self.assertTrue(any("outer checksum mismatch" in e for e in r["errors"]))

        # Truncated ciphertext fails envelope structure and checksum.
        d3 = self.make_v2("trustfarm-20261225T110003Z")
        (d3 / "db.dump.enc").write_bytes((d3 / "db.dump.enc").read_bytes()[:40])
        self._write_checksums(d3, ["db.dump.enc", "media.tar.gz.enc", "manifest.json.enc"])
        r = self.check(d3, passphrase_file=str(self.pass_file), deep=True)
        self.assertFalse(r["ok"])
        self.assertTrue(any("truncated" in e or "envelope" in e or "deep verification failed" in e
                            for e in r["errors"]))

        # Missing media file fails required files.
        d4 = self.make_v2("trustfarm-20261225T110004Z")
        (d4 / "media.tar.gz.enc").unlink()
        r = self.check(d4)
        self.assertFalse(r["ok"])
        self.assertTrue(any("missing" in e for e in r["errors"]))

        # Group/world-readable file or passphrase file fails permissions.
        d5 = self.make_v2("trustfarm-20261224T110000Z")
        os.chmod(d5 / "db.dump.enc", 0o644)
        r = self.check(d5)
        self.assertFalse(r["ok"])
        self.assertTrue(any("group/world accessible" in e for e in r["errors"]))

        bad_pass = self.root / "loose-pass.txt"
        bad_pass.write_text("correct horse battery staple passphrase\n")
        os.chmod(bad_pass, 0o644)
        r = self.check(base, passphrase_file=str(bad_pass))
        self.assertFalse(r["ok"])
        self.assertTrue(any("passphrase file permissions" in e for e in r["errors"]))

    def test_freshness_stale_future_and_latest_selection(self):
        d_old = self.make_v2("trustfarm-20261224T000000Z", stamp="20261224T000000Z")
        d_new = self.make_v2("trustfarm-20261225T110000Z")
        r = self.check(d_old, max_age_hours=6)
        self.assertFalse(r["ok"])
        self.assertTrue(any("stale" in e for e in r["errors"]))
        d_tz = self.make_v2("trustfarm-20261225T105959Z")
        r_future = bhc.check_backup(d_tz, now=self.now - timedelta(days=1),
                                    passphrase_file=str(self.pass_file))
        self.assertFalse(r_future["ok"])
        self.assertTrue(any("future" in e for e in r_future["errors"]))
        self.assertEqual(bhc.find_latest_backup(self.root), d_new)
        (self.root / "not-a-backup").mkdir()
        self.assertEqual(bhc.find_latest_backup(self.root), d_new)
        self.assertIsNone(bhc.find_latest_backup(self.root / "missing-root"))

    def test_legacy_formats_are_reported_and_rejected_by_strict_flags(self):
        d = self.make_legacy_plain("legacy-trustfarm-20261225T110000Z" if False else "trustfarm-20261225T100000Z")
        r = self.check(d)
        self.assertTrue(r["ok"], r["errors"])
        self.assertEqual(r["backup_format"], "legacy-v1-plaintext")
        self.assertFalse(r["authenticated_integrity"])
        self.assertTrue(any("legacy unauthenticated" in w for w in r["warnings"]))
        r = self.check(d, require_encryption=True)
        self.assertFalse(r["ok"])
        r = self.check(d, require_auth_key=True)
        self.assertFalse(r["ok"])

        de = self.make_legacy_encrypted("trustfarm-20261225T105959Z")
        r = self.check(de, require_encryption=True)
        self.assertTrue(r["ok"], r["errors"])
        self.assertEqual(r["backup_format"], "legacy-v1-encrypted")
        self.assertFalse(r["authenticated_integrity"])
        self.assertTrue(any("legacy unauthenticated" in w for w in r["warnings"]))
        r = self.check(de, require_auth_key=True)
        self.assertFalse(r["ok"])
        r = self.check(de, deep=True)
        self.assertTrue(r["ok"])
        self.assertTrue(any("legacy" in w for w in r["warnings"]))

    def test_env_passphrase_supported_and_cli_exit_codes(self):
        d = self.make_v2()
        r = self.check(d, env_passphrase="correct horse battery staple passphrase", deep=True)
        self.assertTrue(r["ok"], r["errors"])
        self.assertTrue(r["manifest_authenticated"])
        self.assertTrue(r["payload_deep_verified"])

        real_stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        cli_root = self.root / "cli-root"
        cli_root.mkdir(mode=0o700)
        d_cli = self.make_v2(f"trustfarm-{real_stamp}", stamp=real_stamp, root=cli_root)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = bhc.main([str(cli_root), "--json", "--max-age-hours", "48"])
        self.assertEqual(code, 0, out.getvalue())
        report = json.loads(out.getvalue())
        self.assertTrue(report["ok"])
        self.assertEqual(Path(report["backup_dir"]), d_cli)

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = bhc.main([str(cli_root), "--json", "--require-auth-key"])
        self.assertEqual(code, 1)
        report = json.loads(out.getvalue())
        self.assertFalse(report["ok"])

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = bhc.main([str(cli_root / "empty-root"), "--json"])
        self.assertEqual(code, 1)
        self.assertFalse(json.loads(out.getvalue())["ok"])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(bhc.main([str(cli_root), "--max-age-hours", "0"]), 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
