"""Stop one owned Agent process tree, protecting against PID reuse."""
from __future__ import annotations
import os
from pathlib import Path
import signal
import time


def process_identity(pid):
    """Return Linux parent/start identity, treating reaped or zombie processes as absent.

    Args:
        pid: Process ID to inspect.
    Returns:
        ``{"parent": int, "started": int}`` or None when the process is gone.
    """
    try:
        fields = (Path("/proc") / str(pid) / "stat").read_text().rsplit(") ", 1)[1].split()
        if fields[0] == "Z":
            return None
        return {"parent": int(fields[1]), "started": int(fields[19])}
    except (OSError, ValueError, IndexError):
        return None


def terminate_tree(pid, started, grace=3.0):
    """Signal only descendants of a verified PID, then the PID itself.

    Args:
        pid: Root process of the tree to stop.
        started: Expected start time from ``process_identity``; a mismatch means the PID was reused.
        grace: Seconds between SIGTERM and SIGKILL.
    Returns:
        The PIDs that were signalled, or an empty list when the root is gone or reused.
    """
    identity = process_identity(pid)
    if identity is None or identity["started"] != started:
        return []
    if pid in (1, os.getpid()):
        raise ValueError("Refusing to stop an unowned process")
    table = {int(p.name): process_identity(int(p.name)) for p in Path("/proc").iterdir() if p.name.isdigit()}
    owned = {pid: identity}
    while True:
        children = {key: value for key, value in table.items() if value and value["parent"] in owned and key not in owned}
        if not children:
            break
        owned.update(children)

    def send(sig):
        for key, expected in reversed(list(owned.items())):
            current = process_identity(key)
            if current and current["started"] == expected["started"]:
                try:
                    os.kill(key, sig)
                except ProcessLookupError:
                    pass
    send(signal.SIGTERM)
    deadline = time.monotonic() + grace
    while time.monotonic() < deadline and any(process_identity(key) == value for key, value in owned.items()):
        time.sleep(0.05)
    send(signal.SIGKILL)
    return list(owned)
