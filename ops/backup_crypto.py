#!/usr/bin/env python3
"""Authenticated backup envelope v2 (TFBK2) for TrustFarm INNOVA.

Format (version 2, encrypt-then-MAC):

    MAGIC (6 bytes b"TFBK2\\x00")
    HEADER_LEN (4-byte big-endian unsigned length)
    HEADER_JSON (canonical UTF-8 JSON, <= 4096 bytes)
    CIPHERTEXT (OpenSSL salted AES-256-CBC blob, including its 16-byte "Salted__" header)
    TAG (32-byte HMAC-SHA256 over MAGIC || HEADER_LEN || HEADER_JSON || CIPHERTEXT)

Key derivation:
- Encryption key + IV are derived by OpenSSL `enc -aes-256-cbc -salt -pbkdf2
  -iter N -md sha256` from the passphrase and a fresh random 8-byte salt per file.
  OpenSSL's PBKDF2-HMAC-SHA256 stream provides a unique key and IV for every
  random salt; the random salt is also recorded in the header and checked
  against the ciphertext's "Salted__" header.
- The MAC key is derived independently with
  PBKDF2-HMAC-SHA256(passphrase, b"TFBK2-MAC-v1:" + salt, N, 32), domain-separated
  from the encryption derivation.
- `open` verifies the HMAC tag in constant time BEFORE invoking decryption, so a
  wrong passphrase or modified header/ciphertext/tag cannot cause plaintext to
  be written or trigger a padding-oracle style partial output.

The legacy v1 format (bare OpenSSL `Salted__` AES-256-CBC blob with unkeyed
SHA-256 checksums and plaintext manifest) is intentionally NOT handled here; it
is supported only by the explicit legacy restore path and can be migrated with
`ops/migrate_backup.sh` without modifying the original backup.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import os
import stat
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

MAGIC = b"TFBK2\x00"
HEADER_MAX = 4096
TAG_LEN = 32
TAG_DOMAIN = b"TFBK2-MAC-v1:"
DEFAULT_ITERATIONS = 600_000
MIN_ITERATIONS = 100_000
MAX_ITERATIONS = 2_000_000
ALLOWED_ALGORITHM = "AES-256-CBC"
ALLOWED_KDF = "PBKDF2-HMAC-SHA256"
ALLOWED_MAC = "HMAC-SHA256"


class CryptoError(RuntimeError):
    pass


def _take_first_line(data: bytes) -> bytes:
    """Match OpenSSL `-pass file:` passphrase reading for one-line files.

    OpenSSL ignores the trailing newline but does not strip a CR (verified
    against LibreSSL 3.3.6); using the first line keeps Python MAC derivation
    consistent with OpenSSL's encryption key derivation.
    """
    return data.split(b"\n", 1)[0]


def read_passphrase(path: str) -> bytes:
    try:
        st = os.stat(path)
    except OSError as exc:
        raise CryptoError("passphrase file is not readable") from exc
    if not stat.S_ISREG(st.st_mode):
        raise CryptoError("passphrase source must be a regular file")
    if st.st_size <= 0 or st.st_size > 64 * 1024:
        raise CryptoError("passphrase file is empty or too large")
    try:
        with open(path, "rb") as fh:
            raw = fh.read()
    except OSError as exc:
        raise CryptoError("passphrase file is not readable") from exc
    pw = _take_first_line(raw)
    if not pw:
        raise CryptoError("passphrase file is empty")
    return pw


def _validate_passphrase_file_mode(path: str) -> None:
    try:
        mode = stat.S_IMODE(os.stat(path).st_mode)
    except OSError as exc:
        raise CryptoError("passphrase file is not readable") from exc
    if mode & 0o077:
        raise CryptoError("passphrase file permissions must not be group/world accessible (use chmod 600)")


def _mac_key(pw: bytes, salt: bytes, iterations: int) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", pw, TAG_DOMAIN + salt, iterations, dklen=32)


def _run_openssl(args: list[str]) -> subprocess.CompletedProcess:
    try:
        proc = subprocess.run(
            ["openssl", *args],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
    except OSError as exc:
        raise CryptoError("openssl is required for backup encryption/decryption") from exc
    if proc.returncode != 0:
        # Never include stdout/stderr that might contain key material or file paths
        # beyond a safe bounded message. OpenSSL stderr does not contain the passphrase.
        detail = proc.stderr.decode("utf-8", "replace").strip().splitlines()
        hint = detail[-1][:160] if detail else f"exit={proc.returncode}"
        raise CryptoError(f"openssl operation failed: {hint}")
    return proc


def seal_file(input_path: str, output_path: str, passphrase_file: str,
              iterations: int = DEFAULT_ITERATIONS) -> dict:
    if not (MIN_ITERATIONS <= iterations <= MAX_ITERATIONS):
        raise CryptoError(f"iterations must be between {MIN_ITERATIONS} and {MAX_ITERATIONS}")
    in_path = Path(input_path)
    out_path = Path(output_path)
    if not in_path.is_file():
        raise CryptoError("input file is missing")
    if in_path.resolve() == out_path.resolve():
        raise CryptoError("input and output paths must differ")
    pw = read_passphrase(passphrase_file)
    if len(pw) < 16:
        raise CryptoError("passphrase must be at least 16 characters")
    _validate_passphrase_file_mode(passphrase_file)
    out_dir = out_path.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp_cipher = None
    tmp_out = None
    try:
        fd, tmp_cipher = tempfile.mkstemp(prefix=".tfbk2-cipher-", dir=str(out_dir))
        os.close(fd)
        os.chmod(tmp_cipher, 0o600)
        _run_openssl([
            "enc", "-aes-256-cbc", "-salt", "-pbkdf2",
            "-iter", str(iterations), "-md", "sha256",
            "-in", str(in_path), "-out", tmp_cipher,
            "-pass", f"file:{passphrase_file}",
        ])
        cipher_size = os.path.getsize(tmp_cipher)
        if cipher_size < 32:
            raise CryptoError("unexpected OpenSSL ciphertext length")
        with open(tmp_cipher, "rb") as ch:
            first = ch.read(16)
        if len(first) < 16 or first[:8] != b"Salted__":
            raise CryptoError("unexpected OpenSSL ciphertext header")
        salt = first[8:16]
        mac_key = _mac_key(pw, salt, iterations)
        header = {
            "cipher": ALLOWED_ALGORITHM,
            "format": "tfbk2",
            "iv_derivation": "openssl-enc-pbkdf2-derived-unique-per-random-salt",
            "kdf": ALLOWED_KDF,
            "mac": ALLOWED_MAC,
            "mac_kdf": "PBKDF2-HMAC-SHA256 domain-separated (TFBK2-MAC-v1: + salt)",
            "salt": base64.b64encode(salt).decode("ascii"),
            "version": 2,
            "iterations": iterations,
        }
        header_bytes = json.dumps(header, sort_keys=True, separators=(",", ":")).encode("utf-8")
        if len(header_bytes) > HEADER_MAX:
            raise CryptoError("header too large")
        len_bytes = struct.pack(">I", len(header_bytes))
        mac = hmac.new(mac_key, MAGIC + len_bytes + header_bytes, hashlib.sha256)
        fd2, tmp_out = tempfile.mkstemp(prefix=".tfbk2-out-", dir=str(out_dir))
        with os.fdopen(fd2, "wb") as dst, open(tmp_cipher, "rb") as src:
            dst.write(MAGIC)
            dst.write(len_bytes)
            dst.write(header_bytes)
            while True:
                chunk = src.read(1024 * 1024)
                if not chunk:
                    break
                mac.update(chunk)
                dst.write(chunk)
            dst.write(mac.digest())
            dst.flush()
            os.fsync(dst.fileno())
        os.chmod(tmp_out, 0o600)
        os.replace(tmp_out, out_path)
        tmp_out = None
        return {"bytes": out_path.stat().st_size, "iterations": iterations,
                "salt_b64": header["salt"]}
    finally:
        if tmp_cipher:
            try:
                os.unlink(tmp_cipher)
            except OSError:
                pass
        if tmp_out:
            try:
                os.unlink(tmp_out)
            except OSError:
                pass


def _parse_header(header_bytes: bytes) -> dict:
    if not (2 <= len(header_bytes) <= HEADER_MAX):
        raise CryptoError("invalid TFBK2 header length")
    try:
        header = json.loads(header_bytes.decode("utf-8"))
    except Exception as exc:
        raise CryptoError("invalid TFBK2 header JSON") from exc
    if not isinstance(header, dict):
        raise CryptoError("invalid TFBK2 header")
    if header.get("format") != "tfbk2" or header.get("version") != 2:
        raise CryptoError("unsupported TFBK2 format version")
    if header.get("cipher") != ALLOWED_ALGORITHM or header.get("kdf") != ALLOWED_KDF \
            or header.get("mac") != ALLOWED_MAC:
        raise CryptoError("unsupported TFBK2 cryptographic parameters")
    iterations = header.get("iterations")
    if not isinstance(iterations, int) or isinstance(iterations, bool) \
            or not (MIN_ITERATIONS <= iterations <= MAX_ITERATIONS):
        raise CryptoError("invalid TFBK2 iteration count")
    try:
        salt = base64.b64decode(header.get("salt", ""), validate=True)
    except Exception as exc:
        raise CryptoError("invalid TFBK2 salt encoding") from exc
    if len(salt) != 8:
        raise CryptoError("invalid TFBK2 salt length")
    return {"header": header, "salt": salt, "iterations": iterations}


def _envelope_layout(fh, file_size: int):
    if file_size < len(MAGIC) + 4 + 2 + 16 + TAG_LEN:
        raise CryptoError("backup envelope is truncated or too small")
    fh.seek(0)
    prefix = fh.read(len(MAGIC) + 4)
    if len(prefix) != len(MAGIC) + 4 or prefix[:len(MAGIC)] != MAGIC:
        raise CryptoError("not a TFBK2 authenticated backup envelope")
    header_len = struct.unpack(">I", prefix[len(MAGIC):])[0]
    if header_len < 2 or header_len > HEADER_MAX:
        raise CryptoError("invalid TFBK2 header length")
    header_start = len(MAGIC) + 4
    header_end = header_start + header_len
    if header_end + 16 + TAG_LEN > file_size:
        raise CryptoError("backup envelope is truncated")
    header_bytes = fh.read(header_len)
    if len(header_bytes) != header_len:
        raise CryptoError("backup envelope is truncated")
    parsed = _parse_header(header_bytes)
    cipher_start = header_end
    cipher_end = file_size - TAG_LEN
    fh.seek(cipher_start)
    salted = fh.read(16)
    if len(salted) != 16 or salted[:8] != b"Salted__" or salted[8:16] != parsed["salt"]:
        raise CryptoError("ciphertext salt does not match authenticated header")
    fh.seek(cipher_end)
    tag = fh.read(TAG_LEN)
    if len(tag) != TAG_LEN:
        raise CryptoError("backup envelope is truncated")
    return header_bytes, parsed, cipher_start, cipher_end, tag


def open_file(input_path: str, output_path: str, passphrase_file: str) -> dict:
    in_path = Path(input_path)
    out_path = Path(output_path)
    if not in_path.is_file():
        raise CryptoError("backup envelope file is missing")
    file_size = in_path.stat().st_size
    with in_path.open("rb") as fh:
        header_bytes, parsed, cipher_start, cipher_end, tag = _envelope_layout(fh, file_size)
        pw = read_passphrase(passphrase_file)
        mac_key = _mac_key(pw, parsed["salt"], parsed["iterations"])
        len_bytes = struct.pack(">I", len(header_bytes))
        mac = hmac.new(mac_key, MAGIC + len_bytes + header_bytes, hashlib.sha256)
        fh.seek(cipher_start)
        remaining = cipher_end - cipher_start
        while remaining > 0:
            chunk = fh.read(min(1024 * 1024, remaining))
            if not chunk:
                raise CryptoError("backup envelope is truncated")
            mac.update(chunk)
            remaining -= len(chunk)
        if not hmac.compare_digest(mac.digest(), tag):
            raise CryptoError("authentication failed: wrong passphrase or corrupted/tampered backup")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_cipher = None
        tmp_out = None
        try:
            fd, tmp_cipher = tempfile.mkstemp(prefix=".tfbk2-cipher-", dir=str(out_path.parent))
            with os.fdopen(fd, "wb") as cf:
                fh.seek(cipher_start)
                remaining = cipher_end - cipher_start
                while remaining > 0:
                    chunk = fh.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise CryptoError("backup envelope is truncated")
                    cf.write(chunk)
                    remaining -= len(chunk)
            os.chmod(tmp_cipher, 0o600)
            fd2, tmp_out = tempfile.mkstemp(prefix=".tfbk2-plain-", dir=str(out_path.parent))
            os.close(fd2)
            os.chmod(tmp_out, 0o600)
            _run_openssl([
                "enc", "-d", "-aes-256-cbc", "-salt", "-pbkdf2",
                "-iter", str(parsed["iterations"]), "-md", "sha256",
                "-in", tmp_cipher, "-out", tmp_out,
                "-pass", f"file:{passphrase_file}",
            ])
            os.replace(tmp_out, out_path)
            tmp_out = None
            return {"bytes": out_path.stat().st_size, "iterations": parsed["iterations"],
                    "salt_b64": base64.b64encode(parsed["salt"]).decode("ascii")}
        finally:
            for tmp in (tmp_cipher, tmp_out):
                if tmp:
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass


def inspect_file(input_path: str) -> dict:
    in_path = Path(input_path)
    if not in_path.is_file():
        raise CryptoError("backup envelope file is missing")
    with in_path.open("rb") as fh:
        header_bytes, parsed, _, _, _ = _envelope_layout(fh, in_path.stat().st_size)
    return {"header": parsed["header"], "envelope_bytes": in_path.stat().st_size}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="TrustFarm TFBK2 authenticated backup envelope")
    sub = parser.add_subparsers(dest="cmd", required=True)
    seal = sub.add_parser("seal")
    seal.add_argument("input")
    seal.add_argument("output")
    seal.add_argument("--passphrase-file", required=True)
    seal.add_argument("--iterations", type=int, default=DEFAULT_ITERATIONS)
    op = sub.add_parser("open")
    op.add_argument("input")
    op.add_argument("output")
    op.add_argument("--passphrase-file", required=True)
    insp = sub.add_parser("inspect")
    insp.add_argument("input")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "seal":
            result = seal_file(args.input, args.output, args.passphrase_file, args.iterations)
            print(json.dumps({"ok": True, "operation": "seal", **result}))
        elif args.cmd == "open":
            result = open_file(args.input, args.output, args.passphrase_file)
            print(json.dumps({"ok": True, "operation": "open", **result}))
        elif args.cmd == "inspect":
            print(json.dumps({"ok": True, "operation": "inspect", **inspect_file(args.input)}))
        return 0
    except CryptoError as exc:
        print(f"backup_crypto: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:  # defensive: never dump traceback with possible paths/secrets
        print(f"backup_crypto: unexpected error: {type(exc).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
