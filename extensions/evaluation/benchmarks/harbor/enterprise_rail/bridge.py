"""Authenticated relay between an enterprise Rail and the owner of a Harbor Trial."""

import argparse
from dataclasses import dataclass, field
from hashlib import sha256
from hmac import compare_digest
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
from pathlib import Path
import re
from secrets import token_urlsafe
from threading import Condition, Thread
from time import monotonic
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

TOOLS = frozenset(("read_file", "write_file", "edit_file", "bash", "grep", "glob"))
FAILURE = "HARBOR_BRIDGE_UNAVAILABLE"
RELAY_VERSION = 3
RELIABILITY_VERSION = 1
RELIABILITY_HOOKS = frozenset(("tool.before", "tool.after", "host.applied", "model.feedback", "provider.error"))
HOOK_PREFIX = "insight-hook-"
PREFLIGHT_CALL = "insight-preflight"
MAX_MESSAGE = 1024 * 1024
OPERATION_WAIT_SECONDS = 55


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        raise ValueError("Invalid session, Trial or call identifier")
    return value


def workspace_directory(value):
    if not isinstance(value, str) or not value.startswith("/") or len(value) > 4096 or not value.isprintable():
        raise ValueError("Invalid Harbor working directory")
    return value


def session_marker(root, session):
    return root / "sessions" / sha256(identifier(session).encode()).hexdigest()


def private_json(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError("Enterprise Harbor configuration must be a private regular file")
    return json.loads(path.read_text())


def write_trace_route(root, session, data):
    if not (root / "trace-routing-v1.ready").is_file():
        raise ValueError("Worker has not loaded the Trace routing extension")
    route = data.get("traceRoute")
    proof = data.get("traceProof")
    if not all(isinstance(x, str) and re.fullmatch(r"[0-9a-f]{64}", x) for x in (route, proof)):
        raise ValueError("Invalid Trace registration")
    # The target is provisioned by the operator, never supplied by the caller.
    target = private_json(root / f"trace-target-{route}.json")
    token = hmac.new(target["token"].encode(), ("jiuwen-trace-v1\n" + target["project"]).encode(), sha256).hexdigest()
    expected = hmac.new(token.encode(), session.encode(), sha256).hexdigest()
    if not compare_digest(sha256(token.encode()).hexdigest(), route) or not compare_digest(expected, proof):
        raise ValueError("Trace registration rejected")
    # A plain session marker activates the sandbox Rail. Trace-only sessions must never create one.
    marker = session_marker(root, session)
    path = marker.with_name("trace-" + marker.name)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
        json.dump({"route": route, "proof": proof}, out)
    return {"traceRoute": route}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        raise HTTPError(request.full_url, code, "Relay redirects are disabled", headers, fp)


def post(url, token, action, body, timeout):
    data = json.dumps(body, ensure_ascii=False).encode()
    request = Request(f"{url.rstrip('/')}/{action}", data=data, method="POST",
                      headers={"Content-Type": "application/json", "Authorization": "Bearer " + token})
    with build_opener(NoRedirect).open(request, timeout=timeout) as reply:
        return json.load(reply)


@dataclass
class Operation:
    request: dict
    reply: dict | None = None


@dataclass
class Binding:
    trial: str
    lease: str
    expires: float
    probe: str | None
    cwd: str
    reliability: bool
    operations: dict = field(default_factory=dict)
    hook_count: int = 0


class Relay:
    def __init__(self, root, client_token, rail_token):
        if min(len(client_token), len(rail_token)) < 32 or client_token == rail_token:
            raise ValueError("Configure two distinct relay tokens, each at least 32 characters")
        self.root = root
        (root / "sessions").mkdir(mode=0o700, parents=True, exist_ok=True)
        self.client_token = client_token
        self.rail_token = rail_token
        self.change = Condition()
        self.bindings = {}

    def register_trace(self, session, data):
        try:
            return 200, write_trace_route(self.root, session, data)
        except FileExistsError:
            return 409, {"error": "Trace route already bound"}
        except (KeyError, AttributeError, OSError, TypeError, ValueError):
            return 403, {"error": "Trace registration rejected"}

    def dispatch(self, action, token, data):
        from_rail = action in ("preflight", "invoke", "hook")
        expected = self.rail_token if from_rail else self.client_token
        if not compare_digest(token, expected):
            return 403, {"error": "Invalid relay credential"}
        if action == "ready":
            return 200, {"version": RELAY_VERSION, "reliabilityVersion": RELIABILITY_VERSION, "traceRouting": 1}
        session = identifier(data["session"])
        with self.change:
            for sid, binding in list(self.bindings.items()):
                if binding.expires <= monotonic():
                    del self.bindings[sid]
            binding = self.bindings.get(session)
            if action == "trace":
                if binding or session_marker(self.root, session).exists():
                    return 409, {"error": "Session already bound"}
                return self.register_trace(session, data)
            if action == "bind":
                if binding or len(self.bindings) >= 64:
                    return 409, {"error": "Session conflict or relay capacity reached"}
                trial = identifier(data["trial"])
                cwd = workspace_directory(data.get("cwd"))
                probe = data["probe"]
                if not isinstance(probe, str) or not re.fullmatch(r"/tmp/insight-harbor-[0-9a-f]{32}", probe):
                    raise ValueError("Invalid Harbor probe path")
                reliability = data.get("reliability", False)
                if type(reliability) is not bool:
                    raise ValueError("Invalid Harbor reliability flag")
                marker = session_marker(self.root, session)
                if marker.exists() or marker.with_name("trace-" + marker.name).exists():
                    return 409, {"error": "Session has already been used"}
                receipt = {}
                if "traceRoute" in data or "traceProof" in data:
                    status, receipt = self.register_trace(session, data)
                    if status != 200:
                        return status, receipt
                try:
                    marker.touch(mode=0o600, exist_ok=False)
                except FileExistsError:
                    return 409, {"error": "Session has already been used for Harbor"}
                lease = token_urlsafe(32)
                self.bindings[session] = Binding(trial, lease, monotonic() + 3600, probe, cwd, reliability)
                return 200, {"lease": lease, **receipt}
            if binding is None:
                return 410, {"error": FAILURE}
            if not from_rail and not compare_digest(data["lease"], binding.lease):
                return 403, {"error": "Invalid Trial lease"}
            if action == "close":
                del self.bindings[session]
                self.change.notify_all()
                return 200, {}
            if action == "preflight":
                # An ordinary Rail must never run an unperturbed reliability Trial.
                if binding.reliability and data.get("reliabilityVersion") != RELIABILITY_VERSION:
                    return 409, {"error": FAILURE}
                verified = {"verified": True, "cwd": binding.cwd}
                if binding.reliability:
                    verified["reliability"] = True
                if binding.probe is None:
                    return 200, verified
                op = binding.operations.get(PREFLIGHT_CALL)
                if op is None:
                    op = binding.operations[PREFLIGHT_CALL] = Operation({
                        "session": session, "trial": binding.trial, "call": PREFLIGHT_CALL,
                        "tool": "read_file", "args": {"file_path": binding.probe}, "probe": True,
                    })
                    self.change.notify_all()
                self.change.wait_for(lambda: self.bindings.get(session) is not binding or op.reply is not None,
                                     timeout=25)
                if self.bindings.get(session) is binding and binding.probe is None:
                    return 200, verified
                return 409, {"error": FAILURE}
            if action == "poll":
                self.change.wait_for(lambda: self.bindings.get(session) is not binding or
                                     any(o.reply is None for o in binding.operations.values()), timeout=1)
                if self.bindings.get(session) is not binding:
                    return 410, {"error": FAILURE}
                pending = next((op.request for op in binding.operations.values() if op.reply is None), None)
                return 200, {"operation": pending}
            call = identifier(data["call"])
            op = binding.operations.get(call)
            if action == "complete":
                if op is None:
                    return 404, {"error": "Unknown tool call"}
                result = data["result"]
                if op.reply is not None and op.reply != result:
                    return 409, {"error": "Conflicting tool results"}
                op.reply = result
                if call == PREFLIGHT_CALL and result == {"success": True}:
                    binding.probe = None
                self.change.notify_all()
                return 200, {}
            if binding.probe is not None or call == PREFLIGHT_CALL:
                return 409, {"error": FAILURE}
            request = {"session": session, "trial": binding.trial, "call": call}
            is_hook = action == "hook"
            if is_hook:
                if not binding.reliability or not re.fullmatch(HOOK_PREFIX + r"[a-f0-9]{32}", call):
                    return 409, {"error": FAILURE}
                event = data["event"]
                if (not isinstance(event, dict) or event.get("hook") not in RELIABILITY_HOOKS
                        or not isinstance(event.get("payload"), dict)):
                    raise ValueError("Invalid reliability hook event")
                if event["hook"] != "provider.error":
                    if event.get("tool") not in TOOLS:
                        raise ValueError("Invalid reliability hook tool")
                    identifier(event.get("call_id"))
                request["event"] = event
                limit = 3072
            elif action == "invoke" and data.get("tool") in TOOLS and isinstance(data.get("args"), dict):
                if binding.reliability and call.startswith(HOOK_PREFIX):
                    return 409, {"error": FAILURE}
                request.update(tool=data["tool"], args=data["args"])
                limit = 512
            else:
                return 400, {"error": "Unsupported Harbor operation"}
            if op is not None and op.request != request:
                return 409, {"error": "Operation ID reused with different arguments"}
            if op is None:
                count = binding.hook_count if is_hook else len(binding.operations) - binding.hook_count
                if count >= limit:
                    return 429, {"error": "Trial operation limit reached"}
                op = binding.operations[call] = Operation(request)
                if is_hook:
                    binding.hook_count += 1
                self.change.notify_all()
            self.change.wait_for(lambda: self.bindings.get(session) is not binding or op.reply is not None,
                                 timeout=OPERATION_WAIT_SECONDS)
            if op.reply is not None and self.bindings.get(session) is binding:
                return 200, op.reply
            return 504, {"error": FAILURE}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        try:
            self.connection.settimeout(65)
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_MESSAGE:
                status, result = 413, {"error": "Invalid request size"}
            else:
                token = self.headers.get("Authorization", "").removeprefix("Bearer ")
                status, result = self.server.relay.dispatch(self.path.lstrip("/"), token,
                                                            json.loads(self.rfile.read(size)))
        except (ValueError, KeyError, TypeError):
            status, result = 400, {"error": "Invalid relay request"}
        body = json.dumps(result, ensure_ascii=False).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (OSError, HTTPException):
            # The operation result remains available to a retry with the same call ID.
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--credentials", type=Path, required=True)
    parser.add_argument("--listen", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18934)
    parser.add_argument("--worker-listen")
    args = parser.parse_args()
    credentials = private_json(args.credentials)
    with ThreadingHTTPServer((args.listen, args.port), Handler) as server:
        server.relay = Relay(args.state, credentials["clientToken"], credentials["railToken"])
        if args.worker_listen:
            with ThreadingHTTPServer((args.worker_listen, args.port), Handler) as worker:
                worker.relay = server.relay
                Thread(target=worker.serve_forever, daemon=True).start()
                server.serve_forever()
        else:
            server.serve_forever()


if __name__ == "__main__":
    main()
