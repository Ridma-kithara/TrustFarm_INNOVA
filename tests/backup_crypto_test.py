#!/usr/bin/env python3
"""Adversarial unit tests for the TFBK2 authenticated backup envelope."""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ops"))

import backup_crypto as bc  # noqa: E402

ITER = bc.MIN_ITERATIONS


class BackupCryptoTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="tf-bc-test-")
        self.dir = Path(self.tmp.name)
        self.pass_file = self.dir / "pass.txt"
        self.pass_file.write_text("correct horse battery staple passphrase\n")
        os.chmod(self.pass_file, 0o600)
        self.wrong_pass_file = self.dir / "wrong.txt"
        self.wrong_pass_file.write_text("incorrect horse battery staple phrase\n")
        os.chmod(self.wrong_pass_file, 0o600)
        self.plain = self.dir / "plain.bin"
        self.plain.write_bytes((b"trustfarm backup payload 0123456789\n" * 5000) + bytes(range(256)))
        self.enc = self.dir / "payload.enc"
        self.out = self.dir / "plain.out"

    def tearDown(self):
        self.tmp.cleanup()

    def seal(self, iterations=ITER):
        return bc.seal_file(str(self.plain), str(self.enc), str(self.pass_file), iterations)

    def test_roundtrip_and_fresh_salt(self):
        info = self.seal()
        self.assertEqual(info["iterations"], ITER)
        parsed = bc.inspect_file(str(self.enc))
        self.assertEqual(parsed["header"]["format"], "tfbk2")
        self.assertEqual(parsed["header"]["version"], 2)
        self.assertEqual(parsed["header"]["cipher"], "AES-256-CBC")
        self.assertEqual(parsed["header"]["mac"], "HMAC-SHA256")
        self.assertEqual(bc.open_file(str(self.enc), str(self.out), str(self.pass_file))["bytes"],
                         self.plain.stat().st_size)
        self.assertEqual(self.out.read_bytes(), self.plain.read_bytes())
        other = self.dir / "payload2.enc"
        bc.seal_file(str(self.plain), str(other), str(self.pass_file), ITER)
        self.assertNotEqual(self.enc.read_bytes(), other.read_bytes())
        self.assertNotEqual(bc.inspect_file(str(self.enc))["header"]["salt"],
                            bc.inspect_file(str(other))["header"]["salt"])

    def test_wrong_passphrase_rejected_without_output(self):
        self.seal()
        with self.assertRaises(bc.CryptoError) as ctx:
            bc.open_file(str(self.enc), str(self.out), str(self.wrong_pass_file))
        self.assertIn("authentication failed", str(ctx.exception))
        self.assertFalse(self.out.exists())

    def test_tampered_ciphertext_tag_and_header_rejected(self):
        self.seal()
        data = self.enc.read_bytes()
        # Layout: magic(6)+len(4)+header(~180)+Salted__(16)+cipher+tag(32).
        pos = len(data) - 64  # ciphertext byte, outside the tag
        cases = {
            "tag": data[:-1] + bytes([data[-1] ^ 1]),
            "ciphertext": data[:pos] + bytes([data[pos] ^ 1]) + data[pos + 1:],
            "header": data[:12] + bytes([data[12] ^ 1]) + data[13:],
            "magic": b"TFBK1\x00" + data[6:],
            "truncated": data[:40],
            "trailing_empty": data[:-32],
        }
        for name, blob in cases.items():
            with self.subTest(case=name):
                bad = self.dir / f"bad-{name}.enc"
                bad.write_bytes(blob)
                out = self.dir / f"out-{name}"
                with self.assertRaises(bc.CryptoError):
                    bc.open_file(str(bad), str(out), str(self.pass_file))
                self.assertFalse(out.exists())
                self.assertFalse(list(self.dir.glob(".tfbk2-*")))

    def test_iteration_bounds_and_manifest_roundtrip(self):
        with self.assertRaises(bc.CryptoError):
            self.seal(bc.MIN_ITERATIONS - 1)
        with self.assertRaises(bc.CryptoError):
            self.seal(bc.MAX_ITERATIONS + 1)
        manifest = self.dir / "manifest.json"
        manifest.write_text('{"format_version":2,"encrypted":true}\n')
        enc_manifest = self.dir / "manifest.json.enc"
        dec_manifest = self.dir / "manifest.out.json"
        bc.seal_file(str(manifest), str(enc_manifest), str(self.pass_file), ITER)
        bc.open_file(str(enc_manifest), str(dec_manifest), str(self.pass_file))
        self.assertEqual(dec_manifest.read_text(), manifest.read_text())

    def test_bad_passphrase_files_and_legacy_blob_rejected(self):
        # A bare legacy OpenSSL ciphertext must never be accepted as TFBK2.
        legacy = self.dir / "legacy.enc"
        os.system(f"openssl enc -aes-256-cbc -salt -pbkdf2 -iter 1000 -md sha256 "
                  f"-in '{self.plain}' -out '{legacy}' -pass 'file:{self.pass_file}' 2>/dev/null")
        with self.assertRaises(bc.CryptoError):
            bc.open_file(str(legacy), str(self.out), str(self.pass_file))
        # Group/world-readable passphrase file is refused on seal.
        os.chmod(self.pass_file, 0o644)
        with self.assertRaises(bc.CryptoError):
            self.seal()
        os.chmod(self.pass_file, 0o600)
        # Empty/short passphrase refused.
        short = self.dir / "short"
        short.write_text("short\n")
        os.chmod(short, 0o600)
        with self.assertRaises(bc.CryptoError):
            bc.seal_file(str(self.plain), str(self.enc), str(short), ITER)
        # Missing input/output path distinctness.
        with self.assertRaises(bc.CryptoError):
            bc.open_file(str(self.dir / "missing.enc"), str(self.out), str(self.pass_file))
        with self.assertRaises(bc.CryptoError):
            bc.seal_file(str(self.plain), str(self.plain), str(self.pass_file), ITER)

    def test_corrupted_manifest_fails_closed(self):
        manifest = self.dir / "manifest.json"
        manifest.write_text('{"a":1}\n')
        enc_manifest = self.dir / "manifest.json.enc"
        bc.seal_file(str(manifest), str(enc_manifest), str(self.pass_file), ITER)
        blob = bytearray(enc_manifest.read_bytes())
        blob[-5] ^= 0x80
        enc_manifest.write_bytes(bytes(blob))
        with self.assertRaises(bc.CryptoError):
            bc.open_file(str(enc_manifest), str(self.dir / "manifest.out"), str(self.pass_file))
        self.assertFalse((self.dir / "manifest.out").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
