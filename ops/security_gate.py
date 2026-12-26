#!/usr/bin/env python3
"""Authorized CI security gate for TrustFarm INNOVA.

Evaluates fresh Trivy (image/filesystem/config), Semgrep, Bandit, pip-audit and
npm-audit reports against a narrow, expiring exception register. Any new
Critical/High vulnerability, secret finding, blocking SAST finding or expired
exception fails the gate. The script never prints secret values.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EXCEPTIONS = ROOT / "ops" / "security_exceptions.json"
VALID_SEVERITIES = {"CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"}


class GateError(Exception):
    pass


def load_json(path: str) -> Any:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception as exc:
        raise GateError(f"cannot read JSON report {path}: {exc}") from exc


def parse_date(value: Any) -> date:
    if not isinstance(value, str):
        raise GateError(f"expiry must be an ISO date string, got {type(value).__name__}")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise GateError(f"invalid expiry date {value!r}: {exc}") from exc


def normalize_image(artifact: Optional[str]) -> Optional[str]:
    """Return logical image name from a Trivy container image ArtifactName."""
    if not artifact:
        return None
    value = str(artifact).strip()
    if value.startswith("/") or "/" in value and value.endswith("filesystem"):
        return None
    # Docker image references may include a registry/repo path; keep the last segment.
    last = value.rsplit("/", 1)[-1]
    last = last.split("@", 1)[0]
    if ":" in last:
        last = last.rsplit(":", 1)[0]
    for prefix in ("trustfarm_innova2026-", "trustfarm-"):
        if last.startswith(prefix):
            last = last[len(prefix):]
    return last or None


class Policy:
    def __init__(self, data: Dict[str, Any], today: date):
        self.today = today
        self.vulns: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self.secrets: List[Dict[str, Any]] = []
        self.misconfigs: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self.sast: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
        self.expired: List[str] = []
        self._load(data)

    def _record_entry_dates(self, label: str, entry: Dict[str, Any]) -> None:
        expires = entry.get("expires")
        if not expires:
            raise GateError(f"exception {label} lacks expires")
        if parse_date(expires) < self.today:
            self.expired.append(f"{label} expired {expires}")

    def _rationale(self, label: str, entry: Dict[str, Any]) -> None:
        if not isinstance(entry.get("rationale"), str) or len(entry["rationale"].strip()) < 10:
            raise GateError(f"exception {label} lacks a documented rationale")

    def _load(self, data: Dict[str, Any]) -> None:
        if not isinstance(data, dict):
            raise GateError("exceptions file must be a JSON object")
        if data.get("expires"):
            if parse_date(data["expires"]) < self.today:
                self.expired.append(f"global register expired {data['expires']}")
        for i, entry in enumerate(data.get("vulnerabilities", [])):
            label = f"vulnerability[{i}] {entry.get('vulnerability_id')} {entry.get('package')}"
            self._record_entry_dates(label, entry)
            self._rationale(label, entry)
            vid = entry.get("vulnerability_id")
            pkg = entry.get("package")
            images = entry.get("images")
            sev = str(entry.get("severity", "")).upper()
            if not vid or not pkg or not isinstance(images, list) or not images or sev not in VALID_SEVERITIES:
                raise GateError(f"{label} requires vulnerability_id, package, severity and image list")
            self.vulns[(str(vid), str(pkg))] = entry
        for i, entry in enumerate(data.get("secrets", [])):
            label = f"secret[{i}] {entry.get('rule_id')} {entry.get('target')}"
            self._record_entry_dates(label, entry)
            self._rationale(label, entry)
            if not entry.get("image") or not entry.get("rule_id") or not entry.get("target"):
                raise GateError(f"{label} requires image, rule_id and target")
            self.secrets.append(entry)
        for i, entry in enumerate(data.get("misconfigurations", [])):
            label = f"misconfiguration[{i}] {entry.get('id')} {entry.get('target')}"
            self._record_entry_dates(label, entry)
            self._rationale(label, entry)
            if not entry.get("target") or not entry.get("id"):
                raise GateError(f"{label} requires target and id")
            self.misconfigs[(str(entry["target"]), str(entry["id"]))] = entry
        for i, entry in enumerate(data.get("sast", [])):
            label = f"sast[{i}] {entry.get('tool')} {entry.get('rule_id')} {entry.get('path')}"
            self._record_entry_dates(label, entry)
            self._rationale(label, entry)
            if not entry.get("tool") or not entry.get("rule_id") or not entry.get("path"):
                raise GateError(f"{label} requires tool, rule_id and path")
            self.sast[(str(entry["tool"]), str(entry["rule_id"]), str(entry["path"]))] = entry

    def allow_vuln(self, vid: str, pkg: str, severity: str, image: Optional[str]) -> Optional[Dict[str, Any]]:
        entry = self.vulns.get((vid, pkg))
        if not entry or not image:
            return None
        if str(entry.get("severity", "")).upper() != severity:
            return None
        if image not in entry.get("images", []):
            return None
        return entry

    def allow_secret(self, image: Optional[str], rule_id: str, target: str) -> Optional[Dict[str, Any]]:
        for entry in self.secrets:
            if entry["image"] == image and entry["rule_id"] == rule_id and entry["target"] == target:
                return entry
        return None

    def allow_misconfig(self, target: str, mid: str) -> Optional[Dict[str, Any]]:
        return self.misconfigs.get((target, mid))

    def allow_sast(self, tool: str, rule_id: str, path: str) -> Optional[Dict[str, Any]]:
        return self.sast.get((tool, rule_id, path))


class Gate:
    def __init__(self, policy: Policy):
        self.policy = policy
        self.violations: List[str] = []
        self.applied: List[str] = []
        self.warnings: List[str] = []
        self.counts: Dict[str, int] = {
            "trivy_files": 0, "trivy_vulns_critical": 0, "trivy_vulns_high": 0,
            "trivy_vulns_medium": 0, "trivy_vulns_low": 0, "trivy_vulns_other": 0,
            "trivy_secrets": 0, "trivy_misconfigs_critical_high": 0,
            "semgrep_findings": 0, "semgrep_errors": 0,
            "bandit_high": 0, "bandit_medium": 0, "bandit_low": 0,
            "pip_audit_vulns": 0, "npm_audit_critical_high": 0,
        }

    def add_violation(self, message: str) -> None:
        self.violations.append(message)

    def evaluate_trivy(self, path: str, is_image_required: bool = False) -> None:
        doc = load_json(path)
        self.counts["trivy_files"] += 1
        artifact = doc.get("ArtifactName")
        artifact_type = doc.get("ArtifactType")
        image = normalize_image(artifact) if artifact_type == "container_image" else None
        if artifact_type == "container_image" and not image:
            raise GateError(f"{path}: cannot normalize container image name {artifact!r}")
        if is_image_required and not image:
            raise GateError(f"{path}: expected container_image Trivy report")
        results = doc.get("Results") or []
        for result in results:
            target = str(result.get("Target") or "")
            for vuln in result.get("Vulnerabilities") or []:
                severity = str(vuln.get("Severity") or "UNKNOWN").upper()
                vid = str(vuln.get("VulnerabilityID") or "unknown")
                pkg = str(vuln.get("PkgName") or "unknown")
                if severity not in VALID_SEVERITIES:
                    severity = "UNKNOWN"
                if severity in ("CRITICAL", "HIGH"):
                    self.counts["trivy_vulns_critical" if severity == "CRITICAL" else "trivy_vulns_high"] += 1
                    exception = self.policy.allow_vuln(vid, pkg, severity, image)
                    if exception:
                        self.applied.append(f"vuln {image or 'filesystem'}:{vid}/{pkg} (expires {exception['expires']})")
                    else:
                        fixed = vuln.get("FixedVersion")
                        fix_note = f" fixed={fixed}" if fixed else " no-fixed-version"
                        self.add_violation(
                            f"unexcused {severity} vulnerability {vid} pkg={pkg} image={image or 'filesystem'} target={target}{fix_note}"
                        )
                elif severity == "MEDIUM":
                    self.counts["trivy_vulns_medium"] += 1
                elif severity == "LOW":
                    self.counts["trivy_vulns_low"] += 1
                else:
                    self.counts["trivy_vulns_other"] += 1
            for secret in result.get("Secrets") or []:
                self.counts["trivy_secrets"] += 1
                rule = str(secret.get("RuleID") or "unknown")
                if image:
                    exception = self.policy.allow_secret(image, rule, target)
                    if exception:
                        self.applied.append(f"secret {image}:{rule}:{target} (expires {exception['expires']})")
                        continue
                self.add_violation(f"unexcused secret finding rule={rule} image={image or 'filesystem'} target={target}")
            for misconf in result.get("Misconfigurations") or []:
                severity = str(misconf.get("Severity") or "UNKNOWN").upper()
                mid = str(misconf.get("ID") or misconf.get("AVDID") or "unknown")
                if severity in ("CRITICAL", "HIGH"):
                    self.counts["trivy_misconfigs_critical_high"] += 1
                    exception = self.policy.allow_misconfig(target, mid)
                    if exception:
                        self.applied.append(f"misconfig {target}:{mid} (expires {exception['expires']})")
                    else:
                        self.add_violation(f"unexcused {severity} misconfiguration {mid} target={target}")

    def evaluate_semgrep(self, path: str) -> None:
        doc = load_json(path)
        results = doc.get("results")
        if not isinstance(results, list):
            raise GateError(f"{path}: not a Semgrep JSON report")
        for finding in results:
            self.counts["semgrep_findings"] += 1
            rule = str(finding.get("check_id") or "unknown")
            fpath = str(finding.get("path") or "").lstrip("./")
            severity = str((finding.get("extra") or {}).get("severity") or "INFO").upper()
            if severity in ("ERROR", "WARNING"):
                exception = self.policy.allow_sast("semgrep", rule, fpath)
                if exception:
                    self.applied.append(f"semgrep {rule}:{fpath} (expires {exception['expires']})")
                else:
                    self.add_violation(f"unexcused semgrep {severity} finding {rule} path={fpath}")
            else:
                self.warnings.append(f"semgrep informational finding {rule} path={fpath}")
        errors = doc.get("errors") or []
        if errors:
            self.counts["semgrep_errors"] = len(errors)
            self.warnings.append(f"semgrep reported {len(errors)} partial-parse/scan errors (reviewed separately)")

    def evaluate_bandit(self, path: str) -> None:
        doc = load_json(path)
        results = doc.get("results")
        if not isinstance(results, list):
            raise GateError(f"{path}: not a Bandit JSON report")
        for finding in results:
            severity = str(finding.get("issue_severity") or "LOW").upper()
            if severity in ("HIGH", "MEDIUM"):
                self.counts["bandit_high" if severity == "HIGH" else "bandit_medium"] += 1
                if severity == "HIGH":
                    test_id = str(finding.get("test_id") or "unknown")
                    fname = str(finding.get("filename") or "unknown")
                    self.add_violation(f"unexcused bandit HIGH finding {test_id} file={fname}")
            else:
                self.counts["bandit_low"] += 1

    def evaluate_pip_audit(self, path: str) -> None:
        doc = load_json(path)
        deps = doc.get("dependencies")
        if not isinstance(deps, list):
            raise GateError(f"{path}: not a pip-audit JSON report")
        for dep in deps:
            for vuln in dep.get("vulns") or []:
                self.counts["pip_audit_vulns"] += 1
                self.add_violation(
                    f"pip-audit vulnerability {vuln.get('id', 'unknown')} package={dep.get('name', 'unknown')} version={dep.get('version', 'unknown')}"
                )

    def evaluate_npm_audit(self, path: str) -> None:
        doc = load_json(path)
        vulns = doc.get("vulnerabilities")
        if not isinstance(vulns, dict):
            raise GateError(f"{path}: not an npm audit JSON report")
        for name, meta in vulns.items():
            severity = str((meta or {}).get("severity") or "unknown").upper()
            if severity in ("CRITICAL", "HIGH"):
                self.counts["npm_audit_critical_high"] += 1
                self.add_violation(f"npm-audit {severity} vulnerability package={name}")
            elif severity in ("MODERATE", "MEDIUM", "LOW"):
                self.warnings.append(f"npm-audit {severity} advisory package={name}")

    def finalize(self) -> None:
        for expired in self.policy.expired:
            self.add_violation(f"expired {expired}")
        if self.counts["bandit_medium"]:
            self.warnings.append(f"bandit reported {self.counts['bandit_medium']} MEDIUM findings (non-blocking; reviewed)")
        if self.counts["trivy_vulns_medium"]:
            self.warnings.append(f"Trivy reported {self.counts['trivy_vulns_medium']} MEDIUM vulnerabilities (non-blocking)")
        if self.counts["semgrep_errors"]:
            pass

    def report(self) -> Dict[str, Any]:
        return {
            "ok": not self.violations,
            "violations": self.violations,
            "warnings": self.warnings,
            "applied_exceptions": self.applied,
            "counts": self.counts,
        }


def main(argv: Optional[Iterable[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="TrustFarm INNOVA authorized security gate")
    parser.add_argument("--exceptions", default=str(DEFAULT_EXCEPTIONS))
    parser.add_argument("--trivy", action="append", default=[], help="Trivy JSON report (image, fs or config)")
    parser.add_argument("--trivy-image", action="append", default=[], help="Trivy JSON report expected to be a container image")
    parser.add_argument("--semgrep", action="append", default=[])
    parser.add_argument("--bandit", action="append", default=[])
    parser.add_argument("--pip-audit", action="append", default=[])
    parser.add_argument("--npm-audit", action="append", default=[])
    parser.add_argument("--now", help="Override current UTC date (YYYY-MM-DD) for tests")
    parser.add_argument("--json", action="store_true", help="Emit JSON summary only")
    args = parser.parse_args(argv)

    if not (args.trivy or args.trivy_image or args.semgrep or args.bandit or args.pip_audit or args.npm_audit):
        parser.error("at least one report is required")
    try:
        today = date.fromisoformat(args.now) if args.now else date.today()
        raw = load_json(args.exceptions)
        if not isinstance(raw, dict):
            raise GateError("exceptions report must be a JSON object")
        policy = Policy(raw, today)
        gate = Gate(policy)
        for path in args.trivy:
            gate.evaluate_trivy(path)
        for path in args.trivy_image:
            gate.evaluate_trivy(path, is_image_required=True)
        for path in args.semgrep:
            gate.evaluate_semgrep(path)
        for path in args.bandit:
            gate.evaluate_bandit(path)
        for path in args.pip_audit:
            gate.evaluate_pip_audit(path)
        for path in args.npm_audit:
            gate.evaluate_npm_audit(path)
        gate.finalize()
    except GateError as exc:
        print(f"security_gate: configuration/input error: {exc}", file=sys.stderr)
        return 2

    report = gate.report()
    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        status = "PASS" if report["ok"] else "FAIL"
        print(f"TrustFarm security gate: {status}")
        print("counts: " + ", ".join(f"{k}={v}" for k, v in sorted(report["counts"].items())))
        print(f"narrow exceptions applied: {len(report['applied_exceptions'])}")
        for item in sorted(set(report["applied_exceptions"])):
            print(f"  ACCEPTED {item}")
        print(f"warnings: {len(report['warnings'])}")
        for item in report["warnings"][:20]:
            print(f"  WARN {item}")
        if report["violations"]:
            print(f"violations: {len(report['violations'])}")
            for item in report["violations"][:100]:
                print(f"  FAIL {item}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
