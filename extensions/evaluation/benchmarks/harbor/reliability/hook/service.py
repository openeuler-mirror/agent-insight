"""Per-trial hook service started inside the task container during Agent configure.

Run as ``python3 service.py settings.json``. It serves the agent-hook/v1 runtime on
loopback, appends every event to ``<logs>/hooks.jsonl`` (synced by Harbor with the
Agent logs), publishes its address in a private discovery file for the Agent
bridge, and stops the Agent process tree shortly before the answer budget ends so
a timed-out Agent cannot keep changing files while Harbor grades.

Standard library only: it runs in arbitrary task images.
"""
from __future__ import annotations
import json
import os
from pathlib import Path
import signal
import sys
import threading
import time

try:
    from .process import process_identity, terminate_tree
    from .runtime import HookRuntime
    from .server import HookServer
except ImportError:  # executed as a script inside the container
    from process import process_identity, terminate_tree
    from runtime import HookRuntime
    from server import HookServer

DISCOVERY = "/tmp/reliability-hook.json"


class WatchedRuntime(HookRuntime):
    """Hook runtime that stops the Agent before Harbor's answer budget ends.

    The deadline counts from service start, which happens during Agent configure
    and therefore before Harbor starts its answer timer. Counting from
    ``bridge.ready`` instead would start tens of seconds late (OpenCode boot and
    plugin load), so Harbor could time out and grade first (HB-010).
    """

    def __init__(self, run_id, rules, sink, deadline_sec=None, margin_sec=5.0, clock=time.monotonic, feedback_limit=None):
        super().__init__(run_id, rules, sink=sink, feedback_limit=feedback_limit)
        self.deadline_sec = deadline_sec
        self.margin_sec = margin_sec
        self.clock = clock
        self.started = clock()
        self.timer = None

    def dispatch(self, event):
        """Record the event, then arm the watchdog on the first bridge.ready with a PID."""
        decision = super().dispatch(event)
        payload = event.get("payload") or {}
        if event.get("hook") == "bridge.ready" and self.timer is None and self.deadline_sec:
            pid = payload.get("pid")
            identity = process_identity(pid) if isinstance(pid, int) else None
            if identity:
                elapsed = self.clock() - self.started
                delay = max(0.0, self.deadline_sec - self.margin_sec - elapsed)
                self.timer = threading.Timer(delay, self.expire, args=(pid, identity["started"]))
                self.timer.daemon = True
                self.timer.start()
        return decision

    def expire(self, pid, started):
        """Stop the Agent tree at the deadline and record that it happened."""
        stopped = terminate_tree(pid, started)
        with self.lock:
            self._emit("watchdog.stopped", tool=None, call_id=None,
                payload={"pid": pid, "stopped": stopped, "deadline_sec": self.deadline_sec, "margin_sec": self.margin_sec,
                    "elapsed_since_service_start_sec": round(self.clock() - self.started, 3)})


def write_private(path, value):
    """Atomically write a JSON file readable only by the current user."""
    path = Path(path)
    temporary = path.with_name(path.name + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as stream:
        json.dump(value, stream)
    temporary.replace(path)


def main(settings_path):
    """Serve hook events for one trial until the container is torn down."""
    settings = json.loads(Path(settings_path).read_text())
    logs = Path(settings["logs"])
    logs.mkdir(parents=True, exist_ok=True)
    events = (logs / "hooks.jsonl").open("a", buffering=1)
    write_lock = threading.Lock()

    def sink(event):
        with write_lock:
            events.write(json.dumps(event, ensure_ascii=False) + "\n")

    runtime = WatchedRuntime(settings["run_id"], settings.get("rules", []), sink,
        deadline_sec=settings.get("agent_timeout_sec"), margin_sec=settings.get("watchdog_margin_sec", 5.0),
        feedback_limit=settings.get("feedback_limit"))
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    with HookServer(runtime) as server:
        write_private(settings.get("discovery", DISCOVERY), {"run_id": settings["run_id"],
            "endpoint": server.url, "token": server.token, "logs": str(logs), "started_at": time.time()})
        stop.wait()
    events.close()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
