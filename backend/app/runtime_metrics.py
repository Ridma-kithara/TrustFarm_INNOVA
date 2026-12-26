"""Best-effort process and cgroup memory/disk metrics for observability.

All values are process-local numbers; no tenant identifiers or secrets are read or
exposed. Missing procfs/cgroup paths degrade gracefully to ``None``.
"""
from __future__ import annotations

import os
import resource
from pathlib import Path
from typing import Optional

_CGROUP_ROOT = Path("/sys/fs/cgroup")


def _read_int(path: str) -> Optional[int]:
    try:
        text = Path(path).read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if not text or text == "max":
        return None
    try:
        return int(text)
    except ValueError:
        return None


def _read_meminfo_kib() -> dict[str, int]:
    out: dict[str, int] = {}
    try:
        lines = Path("/proc/meminfo").read_text(encoding="utf-8").splitlines()
    except OSError:
        return out
    for line in lines:
        if ":" not in line:
            continue
        key, raw = line.split(":", 1)
        parts = raw.strip().split()
        if not parts:
            continue
        try:
            out[key] = int(parts[0])
        except ValueError:
            continue
    return out


def memory_status() -> dict:
    """Return RSS, host/container limits, and file descriptor counts."""
    rss = None
    # /proc/self/status VmRSS is current resident memory (KiB). fall back to ru_maxrss.
    try:
        for line in Path("/proc/self/status").read_text(encoding="utf-8").splitlines():
            if line.startswith("VmRSS:"):
                rss = int(line.split()[1]) * 1024
                break
    except (OSError, ValueError, IndexError):
        rss = None
    if rss is None:
        rss_kb = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        # Linux reports KiB, macOS reports bytes.
        rss = rss_kb if os.uname().sysname == "Darwin" else rss_kb * 1024
    meminfo = _read_meminfo_kib()
    host_total = meminfo.get("MemTotal", 0) * 1024 or None
    host_available = meminfo.get("MemAvailable", 0) * 1024 or None
    cgroup_current = _read_int("/sys/fs/cgroup/memory.current")
    cgroup_limit = _read_int("/sys/fs/cgroup/memory.max")
    if cgroup_current is None:
        cgroup_current = _read_int("/sys/fs/cgroup/memory/memory.usage_in_bytes")
    if cgroup_limit is None:
        cgroup_limit = _read_int("/sys/fs/cgroup/memory/memory.limit_in_bytes")
    try:
        fd_count = len(os.listdir("/proc/self/fd"))
    except OSError:
        fd_count = None
    return {
        "process_rss_bytes": rss,
        "host_total_bytes": host_total,
        "host_available_bytes": host_available,
        "cgroup_usage_bytes": cgroup_current,
        "cgroup_limit_bytes": cgroup_limit,
        "open_fds": fd_count,
    }
