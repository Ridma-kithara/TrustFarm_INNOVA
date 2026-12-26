#!/usr/bin/env python3
"""Unit tests for ops/security_gate.py policy evaluation (stdlib only)."""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ops"))

import security_gate as gate  # noqa: E402


class SecurityGateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="tf-gate-")
        self.dir = Path(self.tmp.name)
        self.exceptions = self.dir / "exceptions.json"
        self.exceptions.write_text(json.dumps({
            "expires": "2027-03-31",
            "vulnerabilities": [{
                "vulnerability_id": "CVE-2026-0001", "package": "libfoo", "severity": "HIGH",
                "images": ["backend"], "expires": "2027-03-31",
                "rationale": "Unfixed upstream base package in pinned image; tracked for refresh.",
            }],
            "secrets": [{
                "image": "db", "rule_id": "private-key", "target": "/etc/ssl/private/snakeoil.key",
                "expires": "2027-03-31", "rationale": "Upstream demo snakeoil key not used for TLS.",
            }],
            "misconfigurations": [{
                "target": "ops/images/postgres/Dockerfile", "id": "DS-0002",
                "expires": "2027-03-31", "rationale": "Upstream entrypoint starts root then drops privileges.",
            }],
            "sast": [{
                "tool": "semgrep", "rule_id": "known.protocol.rule", "path": "backend/app/push.py",
                "expires": "2027-03-31", "rationale": "Protocol-mandated curve; triaged as non-vulnerability.",
            }],
        }))

    def tearDown(self):
        self.tmp.cleanup()

    def _write(self, name: str, data) -> str:
        path = self.dir / name
        path.write_text(json.dumps(data) if not isinstance(data, str) else data)
        return str(path)

    def _run(self, args, now: str | None = None):
        argv = ["--exceptions", str(self.exceptions)] + list(args)
        if now:
            argv += ["--now", now]
        out = io.StringIO()
        err = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = gate.main(argv)
        return rc, out.getvalue(), err.getvalue()

    def _trivy_image(self, name="backend", vulns=None, secrets=None, misconfigs=None) -> str:
        results = []
        if vulns:
            results.append({"Target": "os", "Class": "os-pkgs", "Vulnerabilities": vulns})
        if secrets:
            results.append({"Target": "/etc/ssl/private/snakeoil.key", "Class": "secret", "Secrets": secrets})
        if misconfigs:
            results.append({"Target": "ops/images/postgres/Dockerfile", "Class": "config", "Misconfigurations": misconfigs})
        return self._write(f"{name}.json", {
            "ArtifactName": f"trustfarm_innova2026-{name}:latest",
            "ArtifactType": "container_image",
            "Results": results,
        })

    def _trivy_vuln(self, vid="CVE-2026-0001", pkg="libfoo", sev="HIGH", fixed=None):
        return {"VulnerabilityID": vid, "PkgName": pkg, "Severity": sev, "FixedVersion": fixed}

    def test_clean_reports_pass(self):
        rc, out, err = self._run(["--trivy", self._trivy_image(), "--json"], now="2026-12-26")
        self.assertEqual(rc, 0, out + err)
        self.assertTrue(json.loads(out)["ok"])

    def test_new_critical_or_high_fails_even_if_same_package(self):
        for vid, sev in (("CVE-2099-9999", "HIGH"), ("CVE-2099-0001", "CRITICAL")):
            path = self._trivy_image("backend", [self._trivy_vuln(vid=vid, sev=sev)])
            rc, out, _ = self._run(["--trivy", path, "--json"], now="2026-12-26")
            self.assertEqual(rc, 1, out)
            report = json.loads(out)
            self.assertFalse(report["ok"])
            self.assertTrue(any(vid in v for v in report["violations"]))

    def test_exact_exception_passes_before_expiry_and_fails_after(self):
        path = self._trivy_image("backend", [self._trivy_vuln()])
        rc, out, _ = self._run(["--trivy", path], now="2026-12-26")
        self.assertEqual(rc, 0, out)
        rc2, out2, _ = self._run(["--trivy", path], now="2027-04-01")
        self.assertEqual(rc2, 1, out2)
        self.assertIn("expired", out2)

    def test_exception_requires_matching_image_package_and_severity(self):
        cases = [
            self._trivy_image("web", [self._trivy_vuln()]),
            self._trivy_image("backend", [self._trivy_vuln(pkg="libbar")]),
            self._trivy_image("backend", [self._trivy_vuln(sev="CRITICAL")]),
        ]
        for path in cases:
            rc, out, _ = self._run(["--trivy", path, "--json"], now="2026-12-26")
            self.assertEqual(rc, 1, out)

    def test_secret_findings_fail_unless_exact_path_and_image(self):
        secret = {"RuleID": "private-key", "Severity": "HIGH", "StartLine": 2}
        ok = self._trivy_image("db", secrets=[secret])
        rc, out, _ = self._run(["--trivy", ok, "--json"], now="2026-12-26")
        self.assertEqual(rc, 0, out)
        wrong_image = self._trivy_image("backend", secrets=[secret])
        rc2, out2, _ = self._run(["--trivy", wrong_image], now="2026-12-26")
        self.assertEqual(rc2, 1, out2)
        wrong_rule = self._trivy_image("db", secrets=[{**secret, "RuleID": "other"}])
        rc3, out3, _ = self._run(["--trivy", wrong_rule], now="2026-12-26")
        self.assertEqual(rc3, 1, out3)

    def test_misconfiguration_and_semgrep_exceptions_are_narrow(self):
        mis = self._write("mis.json", {
            "ArtifactName": "tree", "ArtifactType": "filesystem",
            "Results": [{"Target": "ops/images/postgres/Dockerfile", "Class": "config",
                         "Misconfigurations": [{"ID": "DS-0002", "Severity": "HIGH"}]}],
        })
        rc, out, _ = self._run(["--trivy", mis], now="2026-12-26")
        self.assertEqual(rc, 0, out)
        other = self._write("mis2.json", {
            "ArtifactName": "tree", "ArtifactType": "filesystem",
            "Results": [{"Target": "backend/Dockerfile", "Class": "config",
                         "Misconfigurations": [{"ID": "DS-0002", "Severity": "HIGH"}]}],
        })
        rc2, out2, _ = self._run(["--trivy", other], now="2026-12-26")
        self.assertEqual(rc2, 1, out2)

        allowed = self._write("sem.json", {"results": [{
            "check_id": "known.protocol.rule", "path": "backend/app/push.py",
            "extra": {"severity": "WARNING"},
        }]})
        rc3, out3, _ = self._run(["--semgrep", allowed], now="2026-12-26")
        self.assertEqual(rc3, 0, out3)
        new = self._write("sem2.json", {"results": [{
            "check_id": "new.warning", "path": "backend/app/other.py",
            "extra": {"severity": "WARNING"},
        }]})
        rc4, out4, _ = self._run(["--semgrep", new], now="2026-12-26")
        self.assertEqual(rc4, 1, out4)

    def test_bandit_high_pip_and_npm_gates(self):
        bandit = self._write("bandit.json", {"results": [
            {"issue_severity": "LOW", "test_id": "B110", "filename": "a.py"},
            {"issue_severity": "HIGH", "test_id": "B999", "filename": "b.py"},
        ]})
        rc, out, _ = self._run(["--bandit", bandit], now="2026-12-26")
        self.assertEqual(rc, 1, out)
        self.assertIn("B999", out)

        pip = self._write("pip.json", {"dependencies": [
            {"name": "pkg", "version": "1.0", "vulns": []},
            {"name": "bad", "version": "2.0", "vulns": [{"id": "PYSEC-2099-1"}]},
        ]})
        rc2, out2, _ = self._run(["--pip-audit", pip], now="2026-12-26")
        self.assertEqual(rc2, 1, out2)
        self.assertIn("PYSEC-2099-1", out2)

        npm = self._write("npm.json", {"vulnerabilities": {"a": {"severity": "moderate"}}})
        rc3, out3, _ = self._run(["--npm-audit", npm], now="2026-12-26")
        self.assertEqual(rc3, 0, out3)
        npm_high = self._write("npm2.json", {"vulnerabilities": {"a": {"severity": "high"}}})
        rc4, out4, _ = self._run(["--npm-audit", npm_high], now="2026-12-26")
        self.assertEqual(rc4, 1, out4)

    def test_invalid_inputs_return_configuration_error(self):
        rc, _, err = self._run(["--trivy", str(self.dir / "missing.json")])
        self.assertEqual(rc, 2)
        self.assertIn("configuration/input error", err)
        rc2, _, _ = self._run(["--trivy", self._write("bad.json", "{not json")])
        self.assertEqual(rc2, 2)
        rc3, _, _ = self._run(["--trivy-image", self._write("fs.json", {
            "ArtifactName": "tree", "ArtifactType": "filesystem", "Results": []})])
        self.assertEqual(rc3, 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
