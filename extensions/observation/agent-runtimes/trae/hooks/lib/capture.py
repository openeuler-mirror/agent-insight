"""Write bounded, per-session Trae capture queues on macOS and Linux."""

import fcntl
import hashlib
import json
import os
import re
import sys
import time
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path

DAY = 86400
MAX_EVENT_BYTES = 16 * 1024
MAX_SESSION_BYTES = 4 * 1024 * 1024
MAX_SESSION_FILES = 512
COMPACT_FIELDS = {
    "toolInput", "toolResponse", "params", "result", "query", "finalResult",
    "content", "message", "notification", "prompt", "cwd",
}
SENSITIVE_KEY = re.compile(r"api[_-]?key|token|secret|passw(?:ord|d)|auth|private[_-]?key|ssh[_-]?key|bearer|credential|jwt", re.I)
SECRET_TEXT = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----"
    r"|bearer\s+[A-Za-z0-9._-]{10,}"
    r"|(?:api[_-]?key|token|password)[=:]\s*['\"]?[^\s&'\"]+",
    re.I | re.S,
)


def home():
    installed = Path(__file__).resolve().parents[2]
    if (installed / "trae-connection.json").is_file():
        return installed
    return Path(os.environ.get("AGENT_INSIGHT_HOME") or os.environ.get("AGENT_INSIGHT_DIR")
                or Path.home() / ".agent-insight").expanduser()


def settings():
    values = {}
    try:
        with (home() / ".env").open(encoding="utf-8") as env:
            for line in env:
                key, sep, value = line.strip().partition("=")
                if sep and (key.startswith("AGENT_INSIGHT_TRAE_") or key in ("TRAE_DEBUG_RAW", "AGENT_INSIGHT_API_KEY")):
                    values[key] = value.strip("'\"")
    except (OSError, UnicodeError):
        pass
    return {**values, **os.environ}


def limit(config, key, default, lower, upper):
    try:
        return max(lower, min(upper, int(config.get(key, default))))
    except ValueError:
        return default


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def text(value):
    return value if isinstance(value, str) else "" if value is None else str(value)


def redact_text(value):
    return SECRET_TEXT.sub("***", text(value))


def safe_value(value, length, depth=0):
    if depth >= 12:
        return None
    if isinstance(value, str):
        value = redact_text(value)
        return value if len(value) <= length else value[:length] + "..."
    if isinstance(value, dict):
        return {key: "***" if SENSITIVE_KEY.search(key) else safe_value(item, length, depth + 1)
                for key, item in list(value.items())[:64]}
    if isinstance(value, list):
        return [safe_value(item, length, depth + 1) for item in value[:64]]
    return value


def event(kind, session, trace, parent, payload, agent_id="", agent_type=""):
    return {key: value for key, value in {
        "t": utc(), "kind": kind, "sessionID": session, "trace_id": trace,
        "parent_id": parent, "payload": payload, "agent_id": agent_id, "agent_type": agent_type,
    }.items() if value or key == "payload"}


def encode(entry):
    return (json.dumps(entry, ensure_ascii=True, separators=(",", ":")) + "\n").encode("ascii")


def debug(name, raw, config):
    if config.get("TRAE_DEBUG_RAW") != "1":
        return
    folder = home() / "otel_data" / "trae" / "_debug_raw"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    line = encode({"t": utc(), "hook": name, "raw": raw})
    if len(line) <= MAX_EVENT_BYTES:
        file = folder / "hooks.jsonl"
        with file.open("ab") as output:
            fcntl.flock(output, fcntl.LOCK_EX)
            if os.fstat(output.fileno()).st_size + len(line) <= 1024 * 1024:
                output.write(line)


def current_receipt(file, info):
    try:
        return file.with_suffix(".ack").read_text() == f"{info.st_ino}:{info.st_size}"
    except OSError:
        return False


def append_events(entries, config):
    if not entries:
        return
    root = home()
    folder = root / "otel_data" / "trae"
    scope = config.get("AGENT_INSIGHT_API_KEY", "")
    try:
        stored = json.loads((root / "trae-connection.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        return
    else:
        endpoint = stored.get("endpoint") if isinstance(stored, dict) else None
        key = stored.get("apiKey") if isinstance(stored, dict) else None
        if not isinstance(endpoint, str) or not isinstance(key, str) or not re.fullmatch(r"[!-~]{1,4096}", key):
            return
        identity = re.sub(r"/otlp/v1/traces$", "/ingest/upload", endpoint)
        scope = hashlib.sha256((identity + "\0" + key).encode("utf-8")).hexdigest()
        folder = root / "otel_data" / "trae-native" / scope
    folder = folder / "queue"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = hashlib.sha256((scope + "\0" + entries[0]["sessionID"]).encode("utf-8")).hexdigest()
    target = folder / (key + ".jsonl")
    budget = limit(config, "AGENT_INSIGHT_TRAE_SPOOL_MAX_BYTES", 32 * 1024 * 1024, 4096, 128 * 1024 * 1024)
    retention = limit(config, "AGENT_INSIGHT_TRAE_SPOOL_RETENTION_DAYS", 7, 1, 30) * DAY
    reserve = min(MAX_EVENT_BYTES, budget // 8)
    with (folder / ".lock").open("ab") as lock:
        # The lock covers file accounting and append, so concurrent hooks obey the same quota.
        fcntl.flock(lock, fcntl.LOCK_EX)
        inventory = [(file, file.stat()) for file in folder.glob("*.jsonl")]
        used = sum(info.st_size for _, info in inventory)
        count = len(inventory)
        session_size = next((info.st_size for file, info in inventory if file == target), 0)
        now = time.time()
        for file, info in inventory:
            age = now - info.st_mtime
            if file == target or age < 300:
                continue
            at_capacity = used + MAX_EVENT_BYTES > budget or count >= MAX_SESSION_FILES
            if age < DAY and not at_capacity:
                continue
            acked = current_receipt(file, info)
            if age >= retention or (acked and (age >= DAY or at_capacity)):
                file.unlink()
                with suppress(FileNotFoundError):
                    file.with_suffix(".ack").unlink()
                used -= info.st_size
                count -= 1
                if not acked:
                    print("TRAE_SPOOL_EXPIRED: Unconfirmed capture expired", file=sys.stderr)
        if not target.exists() and count >= MAX_SESSION_FILES:
            print("TRAE_SPOOL_FULL: Capture queue at its session limit", file=sys.stderr)
            return
        for entry in entries:
            line = encode(entry)
            if len(line) > min(MAX_EVENT_BYTES, budget - used - reserve, MAX_SESSION_BYTES - session_size - reserve):
                entry = {**entry, "payload": {name: value for name, value in entry["payload"].items()
                                               if name not in COMPACT_FIELDS}}
                entry["payload"]["captureTruncated"] = True
                line = encode(entry)
            if len(line) > min(MAX_EVENT_BYTES, budget - used, MAX_SESSION_BYTES - session_size):
                print("TRAE_SPOOL_FULL: Capture queue at its configured limit", file=sys.stderr)
                continue
            with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "ab") as output:
                output.write(line)
            used += len(line)
            session_size += len(line)


def main():
    config = settings()
    if sys.argv[1] == "debug":
        debug(sys.argv[2], json.load(sys.stdin), config)
    else:
        kind, session, trace, parent, agent, agent_type = sys.argv[2:]
        payload = json.load(sys.stdin)
        append_events([event(kind, session, trace, parent, payload, agent, agent_type)], config)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except (OSError, ValueError, KeyError, RecursionError):
        print("TRAE_CAPTURE_WRITE_FAILED: Unable to record hook event", file=sys.stderr)
