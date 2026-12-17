#!/usr/bin/env python3
"""Two-arm Agent Insight collector benchmark. No platform control-plane dependencies."""

import argparse
import contextlib
import csv
import fcntl
import gzip
import hashlib
import http.client
import importlib.metadata
import json
import math
import os
import platform
import re
import secrets
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from collector_targets import (
    ALIASES,
    CLI,
    CONFIG,
    JS_REPLAY,
    PY_REPLAY,
    SDK,
    TARGETS,
    dump,
    program,
)

CLOCK = time.monotonic
CANCEL = threading.Event()
ARMS = ("baseline", "full")


def url(value):
    u = urlsplit(value)
    if (
        not u.hostname
        or u.username is not None
        or u.query
        or u.fragment
        or not (u.scheme == "https" or u.scheme == "http" and u.hostname in ("127.0.0.1", "localhost", "::1"))
    ):
        raise ValueError("Require HTTPS or local loopback HTTP")
    return u


def send(dest, path, body, headers):
    cls = http.client.HTTPSConnection if dest.scheme == "https" else http.client.HTTPConnection
    with contextlib.closing(cls(dest.hostname, dest.port, timeout=8)) as c:
        c.request("POST", path, body, headers)
        r = c.getresponse()
        return r.status, r.read(4 * 1024 * 1024 + 1)


def otlp(body, kind, proto):
    if proto:
        from importlib import import_module

        key = {"traces": "trace", "logs": "logs", "metrics": "metrics"}[kind]
        module = import_module(f"opentelemetry.proto.collector.{key}.v1.{key}_service_pb2")
        packet = getattr(module, "Export" + key.title() + "ServiceRequest").FromString(body)
        groups = getattr(packet, "resource_" + ("spans" if kind == "traces" else kind))
        return sum(
            len(getattr(s, {"traces": "spans", "logs": "log_records", "metrics": "metrics"}[kind]))
            for g in groups
            for s in getattr(g, "scope_" + ("spans" if kind == "traces" else kind))
        )
    name, records = {
        "traces": ("Spans", "spans"),
        "logs": ("Logs", "logRecords"),
        "metrics": ("Metrics", "metrics"),
    }[kind]
    packet = json.loads(body)
    count = 0
    for group in packet["resource" + name]:
        for scope in group["scope" + name]:
            items = scope[records]
            if not isinstance(items, list) or not all(isinstance(item, dict) and item for item in items):
                raise ValueError("invalid OTLP records")
            count += len(items)
    return count


class Relay(ThreadingHTTPServer):
    """One authenticated loopback receiver per lane. Never fake a successful upload."""

    daemon_threads = True

    def __init__(self, lane):
        self.lane = lane
        super().__init__(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self.server_port}"
        self.thread = threading.Thread(target=self.serve_forever, args=(0.05,), daemon=True)
        self.thread.start()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body=b"{}", mime="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        lane = self.server.lane
        if (
            lane.args.framework != "mcts-xgovernor"
            or self.path != "/api/v1/sessions/fixture/turns/turn1/events"
        ):
            return self.reply(404)
        common = {"runtime_id": "fixture", "turn_id": "turn1"}
        events = [
            dict(common, kind="output_delta", sequence=1, stream_id="assistant", delta=lane.answer),
            dict(common, kind="turn_completed", outcome="completed"),
        ]
        self.reply(
            200,
            "".join("data: " + json.dumps(event) + "\n\n" for event in events).encode(),
            "text/event-stream",
        )

    def do_POST(self):
        lane = self.server.lane
        uploaded = False
        try:
            self.connection.settimeout(10)

            if lane.args.framework == "mcts-xgovernor" and self.path == "/api/v1/sessions/turns":
                return self.reply(200, b'{"turn_id":"turn1","runtime_id":"fixture"}')
            if not lane.full and self.path in {
                base + name for name in lane.signals for base in (lane.base, "/v1/")
            }:
                lane.invalid = True
            if (
                self.headers.get("Authorization") != "Bearer " + lane.key
                and self.headers.get("x-api-key") != lane.key
            ):
                return self.reply(403)
            if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
                data = bytearray()
                while True:
                    size = int(self.rfile.readline(80).split(b";")[0], 16)
                    if not size:
                        break
                    if size < 0 or size + len(data) > 16 * 1024**2:
                        return self.reply(413)
                    data.extend(self.rfile.read(size))
                    if self.rfile.read(2) != b"\r\n":
                        return self.reply(400)
                raw = bytes(data)
            else:
                size = int(self.headers.get("Content-Length", 0))
                if size < 1 or size > 16 * 1024**2:
                    return self.reply(413)
                raw = self.rfile.read(size)
            if self.path == "/v1/responses" and lane.args.framework == "codex":
                return self.reply(*responses(lane))
            if self.path.split("?")[0] == "/v1/messages" and lane.args.framework == "claude":
                return self.reply(*anthropic(lane, json.loads(raw)))
            if self.path == "/v1/chat/completions":
                return self.reply(*lane.model(json.loads(raw)))
            kind = self.path.split("/")[-1]
            if kind not in lane.signals or self.path not in (lane.base + kind, "/v1/" + kind):
                return self.reply(404)
            with lane.io_lock:
                lane.requests += 1
                lane.inflight += 1
                uploaded = True
                lane.upload_bytes += len(raw)
                lane.last_io = CLOCK()
            if not lane.full:
                lane.invalid = True
                return self.reply(409)
            mime = self.headers.get_content_type()
            proto = mime in ("application/x-protobuf", "application/protobuf")
            headers = {"Content-Type": mime, "Authorization": "Bearer " + lane.args.token}
            if self.headers.get("Idempotency-Key"):
                headers["Idempotency-Key"] = self.headers["Idempotency-Key"]
            body = raw
            if self.headers.get("Content-Encoding") == "gzip":
                import io

                with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
                    body = stream.read(32 * 1024**2 + 1)
                if len(body) > 32 * 1024**2:
                    return self.reply(413)
                headers["Content-Encoding"] = "gzip"
            count = otlp(body, kind, proto)
            if not count and lane.args.framework != "mcts-xgovernor":
                return self.reply(400)
            status, response = send(lane.args.dest, lane.base + kind, raw, headers)
            lane.http = status
            if status != 200:
                return self.reply(status)
            if proto:
                # The project's OTLP protobuf success response is empty.
                if response:
                    return self.reply(502)
            else:
                ack = json.loads(response)
                if (
                    not isinstance(ack, dict)
                    or set(ack) - {"partialSuccess"}
                    or any(
                        int(v)
                        for k, v in (ack.get("partialSuccess") or {}).items()
                        if k.startswith("rejected")
                    )
                ):
                    return self.reply(502)
            if lane.args.framework == "opencode" and not lane.args.driver and not proto:
                for g in json.loads(body)["resourceSpans"]:
                    for scope in g["scopeSpans"]:
                        for span in scope["spans"]:
                            attrs = {
                                v["key"]: v["value"].get("stringValue", "")
                                for v in span.get("attributes", [])
                            }
                            if lane.answer in attrs.get("output", ""):
                                lane.final = True
                            if attrs.get("subagentSessionId"):
                                lane.child_spans.add(attrs["subagentSessionId"])
            with lane.io_lock:
                lane.received[kind] = lane.received.get(kind, 0) + count
                lane.acks += 1
                lane.last_ack = lane.last_io = CLOCK()
            return self.reply(200, response, mime)
        except Exception as exc:  # noqa: BLE001 - malformed protocol input must fail the request
            lane.errors.add(type(exc).__name__)
            with contextlib.suppress(OSError):
                self.reply(502)
        finally:
            if uploaded:
                with lane.io_lock:
                    lane.inflight -= 1


def sse(events):
    data = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)
    return 200, data.encode(), "text/event-stream"


def responses(lane):
    item = {
        "id": "msg_abc",
        "type": "message",
        "role": "assistant",
        "status": "completed",
        "content": [{"type": "output_text", "text": lane.answer, "annotations": []}],
    }
    result = {
        "id": "resp_abc",
        "object": "response",
        "model": "test",
        "status": "completed",
        "output": [item],
        "usage": {"input_tokens": 20, "output_tokens": 8, "total_tokens": 28},
    }
    return sse(
        [
            {"type": "response.created", "response": dict(result, status="in_progress", output=[])},
            {
                "type": "response.output_item.added",
                "output_index": 0,
                "item": dict(item, content=[], status="in_progress"),
            },
            {
                "type": "response.output_text.delta",
                "item_id": item["id"],
                "output_index": 0,
                "content_index": 0,
                "delta": lane.answer,
            },
            {"type": "response.output_item.done", "item": item, "output_index": 0},
            {"type": "response.completed", "response": result},
        ]
    )


def anthropic(lane, req):
    content = {"type": "text", "text": lane.answer}
    message = {
        "id": "msg_abc",
        "type": "message",
        "role": "assistant",
        "model": req["model"],
        "content": [content],
        "stop_reason": "end_turn",
        "stop_sequence": None,
        "usage": {"input_tokens": 20, "output_tokens": 8},
    }
    if not req.get("stream"):
        return 200, json.dumps(message).encode()
    return sse(
        [
            {"type": "message_start", "message": dict(message, content=[], stop_reason=None)},
            {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": lane.answer}},
            {"type": "content_block_stop", "index": 0},
            {
                "type": "message_delta",
                "delta": {"stop_reason": "end_turn", "stop_sequence": None},
                "usage": {"output_tokens": 8},
            },
            {"type": "message_stop"},
        ]
    )


def controlled(lane, req):
    """Drive real tool calls. Only read fixture files and delegate bounded tasks."""
    msgs = req["messages"]
    prompt = " ".join(json.dumps(m["content"]) for m in msgs if m["role"] == "user")
    sub = re.search(r"BENCH_CHILD_(\d+)", prompt)
    child = int(sub.group(1)) if sub else None
    tag = f"CHILD_DONE_{child}" if sub else lane.answer
    replies = [json.dumps(m.get("content")) for m in msgs if m["role"] == "tool"]
    tools = {t["function"]["name"]: t["function"] for t in req.get("tools", [])}
    if lane.args.debug and not lane.calls:
        print(
            "tools",
            list(tools),
            "delegation",
            [
                (k, t.get("parameters", {}).get("properties", {}).keys())
                for k, t in tools.items()
                if k in ("task", "subagent")
            ],
            file=sys.stderr,
        )
    lane.calls += 1
    calls = []

    def call(names, candidates, index):
        name = next((k for k in names if k in tools), None)
        if name is None:
            raise ValueError("missing tool")
        props = tools[name]["parameters"]["properties"]
        inp = {k: v for k, v in candidates.items() if k in props}
        calls.append(
            {
                "id": f"call_{lane.calls}_{index}",
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(inp)},
            }
        )

    if lane.children and child is None:
        if not replies:
            for i in range(lane.children):
                task = f"BENCH_CHILD_{i} Read the assigned files. Return CHILD_DONE_{i}."
                call(
                    ["task", "subagent"],
                    {
                        "description": f"Review module {i}",
                        "prompt": task,
                        "task": task,
                        "agent": "explore",
                        "subagent_type": "explore",
                        "subagentType": "explore",
                    },
                    i,
                )
        else:
            for i in range(lane.children):
                if i in lane.read_done and f"CHILD_DONE_{i}" in prompt + " ".join(replies):
                    lane.child_done.add(i)
            if len(lane.child_done) != lane.children:
                tag = "Waiting for child results"
    elif lane.reads:
        seen = {i for i in range(lane.reads) if any(f"INSIGHT_FILE_{i:03}_" in m for m in replies)}
        if len(seen) < lane.reads and len(replies) < lane.reads:
            i = len(replies)
            file = str(lane.cwd / f"module_{i}.py")
            call(
                ["read", "read_file", "Read"],
                {"path": file, "filePath": file, "file_path": file, "absolute_path": file},
                i,
            )
        elif len(seen) != lane.reads:
            tag = "INCOMPLETE"
        else:
            lane.read_done.add(child)
            if child is not None:
                lane.child_windows[child][1] = CLOCK()
    if child is not None and child not in lane.child_windows:
        lane.child_windows[child] = [CLOCK(), None]
    if calls:
        return {"role": "assistant", "content": None, "tool_calls": calls}
    return {"role": "assistant", "content": tag}


def chat(lane, req):
    if lane.args.model == "real":
        req.pop("tools", None)
        req.pop("tool_choice", None)
        req["model"] = lane.args.model_id
        req["stream"] = False
        req.pop("stream_options", None)
        u = lane.args.model_url
        status, data = send(
            u,
            u.path.rstrip("/") + "/chat/completions",
            json.dumps(req).encode(),
            {"Content-Type": "application/json", "Authorization": "Bearer " + lane.args.model_key},
        )
        if status != 200:
            raise ValueError("model")
        message = json.loads(data)["choices"][0]["message"]
        if message.get("tool_calls"):
            raise ValueError("unexpected model tool request")
    else:
        message = controlled(lane, req)
    finish = "tool_calls" if message.get("tool_calls") else "stop"
    data = {"id": f"chatcmpl-{lane.calls}", "created": int(time.time()), "model": req["model"]}
    if not req.get("stream"):
        return 200, json.dumps(
            dict(
                data,
                object="chat.completion",
                choices=[{"index": 0, "message": message, "finish_reason": finish}],
                usage={"prompt_tokens": 32, "completion_tokens": 8, "total_tokens": 40},
            )
        ).encode()
    for i, c in enumerate(message.get("tool_calls") or []):
        c["index"] = i

    def chunk(delta, end):
        return (
            "data: "
            + json.dumps(
                dict(
                    data,
                    object="chat.completion.chunk",
                    choices=[{"index": 0, "delta": delta, "finish_reason": end}],
                )
            )
            + "\n\n"
        )

    return 200, (chunk(message, None) + chunk({}, finish) + "data: [DONE]\n\n").encode(), "text/event-stream"


class Lane:
    def __init__(self, a, arm, root, answer):
        self.args = a
        self.arm = arm
        self.full = arm == "full"
        self.signals = TARGETS["langchain" if a.framework == "langgraph" else a.framework][1:]
        self.base = "/v1/projects/default/observation/otlp/v1/"
        self.root = root
        self.cwd = root / "workspace"
        self.key = secrets.token_hex(24)
        self.answer = answer
        self.children = a.subagents
        self.reads = a.reads
        self.calls = self.requests = self.upload_bytes = 0
        self.errors = set()
        self.received = {}
        self.io_lock = threading.Lock()
        self.inflight = self.acks = 0
        self.final = a.framework != "opencode" or bool(a.driver)
        self.child_spans = set()
        self.read_done = set()
        self.child_done = set()
        self.child_windows = {}
        self.lock = threading.Lock()
        self.http = self.first = self.last_ack = self.last_io = self.proc = self.end = None
        self.invalid = False
        self.text = ""
        self.helper = None
        self.prompt = f"Inspect the fixture. Return exactly {answer} as final text."
        if self.reads:
            self.prompt += (
                f" Read module_0.py through module_{self.reads - 1}.py and check their dependencies."
            )
        if self.children:
            self.prompt += (
                f" Delegate to {self.children} separate explore subagents using task. Check every result."
            )

    def model(self, req):
        with self.lock:
            return chat(self, req)

    def prepare(self):
        self.relay = Relay(self)
        for d in ("home", "tmp", "insight", "workspace", "cache", "config", "data", "state"):
            (self.root / d).mkdir(parents=True)
        for i in range(self.reads):
            (self.cwd / f"module_{i}.py").write_text(
                f"# INSIGHT_FILE_{i:03}_\nfrom module_{(i + 1) % self.reads} import check\n"
                + "\n".join(f"def check_{j}(n): return n * {i + j}" for j in range(20))
            )
        self.env = {
            "PATH": os.environ["PATH"],
            "HOME": str(self.root / "home"),
            "PWD": str(self.cwd),
            "TMPDIR": str(self.root / "tmp"),
            "LC_ALL": "C",
            "PYTHONUTF8": "1",
            "PYTHONUNBUFFERED": "1",
            "XDG_CONFIG_HOME": str(self.root / "config"),
            "XDG_CACHE_HOME": str(self.root / "cache"),
            "XDG_DATA_HOME": str(self.root / "data"),
            "XDG_STATE_HOME": str(self.root / "state"),
        }
        self.cmd = program(self, self.env)

    def launch(self):
        self.start = CLOCK()
        self.proc = subprocess.Popen(
            self.cmd,
            cwd=self.cwd,
            env=self.env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        self.readers = [
            threading.Thread(target=self.reader, args=(stream,), daemon=True)
            for stream in (self.proc.stdout, self.proc.stderr)
        ]
        self.joined = False
        for t in self.readers:
            t.start()
        threading.Thread(target=self.watch, daemon=True).start()

    def reader(self, stream):
        for raw in stream:
            line = raw.decode(errors="replace").strip()
            if stream is self.proc.stderr:
                if self.args.debug and "Error" in line:
                    print("CLI emitted an error", file=sys.stderr)
                continue
            text = ""
            if self.args.command_json:
                if line.strip() == self.answer:
                    text = line.strip()
            elif self.args.driver:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(event, dict):
                    continue
                if event.get("event") == "text" and isinstance(event.get("text"), str):
                    text = event["text"]
                if event.get("event") == "complete" and event.get("id") == self.answer:
                    self.driver_completed = event
            elif (
                self.args.replay
                or self.args.framework in SDK
                or self.args.framework in ("xiaoo", "openclaw", "mcts-xgovernor")
            ):
                if self.answer in line:
                    text = self.answer
            else:
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(e, dict):
                    continue
                if self.args.framework == "codex":
                    if e.get("type") == "item.completed" and e.get("item", {}).get("type") == "agent_message":
                        text = e["item"]["text"]
                elif self.args.framework == "opencode":
                    if e.get("type") == "text":
                        text = e.get("part", {}).get("text", "")
                elif self.args.framework == "pi-agent":
                    ae = e.get("assistantMessageEvent", {})
                    if ae.get("type") == "text_delta":
                        text = ae["delta"]
                elif e.get("type") == "assistant":
                    text = "".join(
                        m.get("text", "")
                        for m in e.get("message", {}).get("content", [])
                        if m.get("type") == "text"
                    )

            if text:
                self.first = self.first or CLOCK()
                self.text = (self.text + text)[-16384:]

    def watch(self):
        self.proc.wait()
        self.end = CLOCK()

    def done(self, now):
        if self.end is not None and not self.joined:
            self.joined = True
            if self.helper and self.helper.poll() is None:
                self.helper.terminate()
            for t in self.readers:
                t.join(0.1)
        if self.end is None:
            return False
        if self.proc.returncode:
            return True
        if not self.full:
            return now - self.end >= self.args.quiet
        return (
            bool(
                not self.inflight
                and self.final
                and self.last_ack
                and now - max(self.end, self.last_io) >= self.args.quiet
            )
            or now - self.end >= self.args.ack_timeout
        )

    def result(self):
        a = self.args
        failure = None
        completed_reads = self.reads
        if self.end is None:
            failure = "timeout"
        elif self.proc.returncode:
            failure = "exit_" + str(self.proc.returncode)
        elif self.invalid or (not self.full and self.requests):
            failure = "baseline_emitted"
        elif a.driver and not a.command_json:
            d = getattr(self, "driver_completed", {})
            reported = d.get("children", [])
            if (
                not d
                or not self.first
                or type(d.get("reads", 0)) is not int
                or d.get("reads", 0) < self.reads * max(1, self.children)
                or not isinstance(reported, list)
                or not all(isinstance(c, str) and c for c in reported)
                or len(set(reported)) != self.children
            ):
                failure = "driver_evidence"
            else:
                self.child_done.update(reported)
                completed_reads = d.get("reads", 0)
        elif self.answer not in self.text:
            failure = "output"
        elif self.children and len(self.child_done) != self.children:
            failure = "children"
        elif (
            self.reads
            and a.framework not in SDK
            and not a.replay
            and len(self.read_done) != max(1, self.children)
        ):
            failure = "workload"
        if (
            self.full
            and not failure
            and (
                self.requests != self.acks
                or not self.received.get(self.signals[0])
                or not self.last_ack
                or self.last_ack < self.last_io
                or self.inflight
                or not self.final
            )
        ):
            failure = "upload"
        if (
            self.full
            and not failure
            and a.framework == "opencode"
            and not a.driver
            and len(self.child_spans) < self.children
        ):
            failure = "child_trace_missing"
        if not a.driver and not a.replay and a.framework not in SDK:
            completed_reads = len(self.read_done) * self.reads
        intervals = [(s, t) for s, t in self.child_windows.values() if t]
        parallel = max((sum(l <= s < r for l, r in intervals) for s, _ in intervals), default=0)
        return {
            "durationMs": (self.end - self.start) * 1000 if self.end else None,
            "firstTextMs": (self.first - self.start) * 1000 if self.first else None,
            "tailMs": max(0, self.last_ack - self.end) * 1000 if self.last_ack and self.end else None,
            "success": not failure,
            "error": failure,
            "uploadRequests": self.requests,
            "acknowledged": self.acks,
            "uploadBytes": self.upload_bytes,
            "received": self.received,
            "http": self.http,
            "reads": completed_reads if not failure else None,
            "children": len(self.child_done),
            "childSpans": len(self.child_spans),
            "overlappingChildCalls": parallel,
            "relayErrors": sorted(self.errors),
        }

    def close(self):
        if self.proc:
            if self.proc.poll() is None:
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(self.proc.pid, signal.SIGKILL)
            self.proc.wait()
            for stream in (self.proc.stdout, self.proc.stderr):
                stream.close()
        if self.helper:
            if self.helper.poll() is None:
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(self.helper.pid, signal.SIGKILL)
            self.helper.wait()
        if hasattr(self, "relay"):
            self.relay.shutdown()
            self.relay.server_close()


def disk(root):
    total = 0
    for path, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in ("node_modules", ".npm")]
        for name in files:
            with contextlib.suppress(OSError):
                f = Path(path, name)
                if not f.is_symlink():
                    total += f.stat().st_size
    return total


class Monitor:
    def __init__(self, root, lanes):
        self.lanes = lanes
        self.root = root
        self.initial = disk(root)
        self.peak = self.growth = 0
        self.processes = {}
        self.cpu = {}
        self.initial_cpu = {}
        for lane in lanes:
            if lane.helper:
                with contextlib.suppress(psutil.Error):
                    c = psutil.Process(lane.helper.pid).cpu_times()
                    self.initial_cpu[lane.helper.pid] = c.user + c.system
        self.count = 0
        self.read_bytes = {}
        self.written_bytes = {}

    def sample(self):
        for lane in self.lanes:
            if not lane.proc:
                continue
            if lane.helper and lane.helper.poll() is None:
                with contextlib.suppress(psutil.Error, ProcessLookupError, PermissionError):
                    self.processes[lane.helper.pid] = psutil.Process(lane.helper.pid)
            if lane.end is None:
                with contextlib.suppress(psutil.Error, ProcessLookupError, PermissionError):
                    p = psutil.Process(lane.proc.pid)
                    self.processes[p.pid] = p
                    for child in p.children(recursive=True):
                        self.processes[child.pid] = child
            # OpenCode detaches its uploader. Verify the isolated path before tracking it.
            log = lane.root / "insight/logs/opencode_plugin.log"
            if log.exists():
                for pid in set(map(int, re.findall(r"childPid=(\d+)", log.read_text(errors="replace")))):
                    if pid in self.processes:
                        continue
                    with contextlib.suppress(psutil.Error, ProcessLookupError, PermissionError):
                        p = psutil.Process(pid)
                        if str(lane.root / "insight/opencode-uploader.cjs") in p.cmdline():
                            self.processes[pid] = p
        rss = 0
        for pid, p in list(self.processes.items()):
            try:
                if not p.is_running():
                    raise psutil.NoSuchProcess(pid)
                with p.oneshot():
                    c = p.cpu_times()
                    key = (pid, p.create_time())
                    if pid in self.initial_cpu:
                        self.cpu[key] = max(0, c.user + c.system - self.initial_cpu[pid])
                    else:
                        self.cpu[key] = c.user + c.system
                    rss += p.memory_info().rss
                    if hasattr(p, "io_counters"):
                        io = p.io_counters()
                        self.read_bytes[pid] = io.read_bytes
                        self.written_bytes[pid] = io.write_bytes
            except (psutil.Error, ProcessLookupError, PermissionError):
                self.processes.pop(pid, None)
        self.peak = max(rss, self.peak)
        self.growth = max(self.growth, disk(self.root) - self.initial)
        self.count += 1

    def stop(self):
        for p in self.processes.values():
            with contextlib.suppress(psutil.Error, ProcessLookupError, PermissionError):
                if p.is_running():
                    p.kill()


def measure(a, arm, width, ids):
    with tempfile.TemporaryDirectory(prefix="insight-bench-") as folder:
        root = Path(folder).resolve()
        lanes = [Lane(a, arm, root / str(i), ids[i]) for i in range(width)]
        monitor = None
        try:
            for lane in lanes:
                lane.prepare()
            monitor = Monitor(root, lanes)
            start = CLOCK()
            for lane in lanes:
                lane.launch()
            next_sample = start
            while True:
                if CANCEL.is_set():
                    raise KeyboardInterrupt
                now = CLOCK()
                if now >= next_sample:
                    monitor.sample()
                    next_sample = now + a.interval / 1000
                done = [l.done(CLOCK()) for l in lanes]
                if all(done) or now - start > a.timeout + a.ack_timeout:
                    break
                for l in lanes:
                    if l.end is None and now - l.start > a.timeout:
                        break
                else:
                    time.sleep(0.005)
                    continue
                break
            monitor.sample()
            end = CLOCK()
            cpu = sum(monitor.cpu.values())
            return {
                "arm": arm,
                "concurrency": width,
                "samples": [l.result() for l in lanes],
                "windowSec": end - start,
                "cpuMs": cpu * 1000,
                "cpuPct": 100 * cpu / (end - start) / a.cores if monitor.peak else None,
                "rssMiB": monitor.peak / 2**20,
                "memoryPct": 100 * monitor.peak / a.memory if monitor.peak else None,
                "diskMiB": monitor.growth / 2**20,
                "diskPct": 100 * monitor.growth / shutil.disk_usage(root).total,
                "observations": monitor.count,
                "readBytes": sum(monitor.read_bytes.values()) if monitor.read_bytes else None,
                "writeBytes": sum(monitor.written_bytes.values()) if monitor.written_bytes else None,
            }
        finally:
            if monitor:
                monitor.stop()
            for l in lanes:
                l.close()


def package(name):
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def args():
    parser = argparse.ArgumentParser(
        description="Agent Insight 采集器性能压测工具，对比未加载和完整上报两组任务。",
        usage="%(prog)s [选项]",
        add_help=False,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""运行压测前设置两个环境变量（查看帮助、列举和检测框架时无需设置）
  AGENT_INSIGHT_PLATFORM_URL   平台 Web 地址，含协议和端口，不含页面路径
  AGENT_INSIGHT_CAPTURE_TOKEN  当前账号在「配置 → 客户端安装」获取的个人上报 Key

在仓库根目录运行示例
  python3 tools/collector_performance.py --framework opencode --profile quick --interval 50 --quiet 1
  python3 tools/collector_performance.py --framework opencode --profile standard
  python3 tools/collector_performance.py --framework opencode --profile stress --iterations 10 --interval 50

框架限制、参数组合和排错见 tools/collector_performance.md。""",
    )
    basic = parser.add_argument_group("框架与报告")
    basic.add_argument("-h", "--help", action="help", help="显示帮助并退出")
    basic.add_argument("--list-frameworks", action="store_true", help="列出脚本支持的框架和上报信号")
    basic.add_argument("--detect", action="store_true", help="查找本机 CLI 或 SDK，不验证上报")
    basic.add_argument("--framework", default="opencode", help="指定一个框架，默认 opencode")
    basic.add_argument("--binary", help="指定 CLI 路径，默认从 PATH 查找")
    basic.add_argument("--output", type=Path, help="新报告目录，默认在当前目录按框架名和时间创建")
    basic.add_argument("--debug", action="store_true", help="显示工具调用等调试信息")

    load = parser.add_argument_group(
        "测试模式与负载", "显式参数覆盖预设。每档并发数 × (1 + 子 Agent 数) 不超过 40。"
    )
    load.add_argument(
        "--profile", choices=CONFIG["profiles"], default="quick", help="快速、标准、压力测试，默认 quick"
    )
    load.add_argument(
        "--scenario", choices=["concurrent", "complex", "subagent", "mixed"],
        help="并发、复杂、子 Agent 或混合任务，默认由预设决定",
    )
    load.add_argument("--concurrency", help="主任务并发数 1–8，多档用英文逗号分隔，如 2,4")
    load.add_argument("--subagents", type=int, help="每个主任务的子 Agent 数，委派场景 1–8，其余为 0")
    load.add_argument("--reads", type=int, help="每个执行者的读取次数，concurrent 为 0，其余为 1–50")
    load.add_argument("--iterations", type=int, help="每档正式轮数 1–300")
    load.add_argument("--warmup", type=int, help="每档预热轮数 0–10，真实上报但不计入统计")
    load.add_argument(
        "--model", choices=["controlled", "real"], default="controlled",
        help="默认受控响应。真实模型仅限 OpenCode 和 Pi 的内置 concurrent 场景，可能计费",
    )

    timing = parser.add_argument_group("资源采样与超时")
    timing.add_argument("--interval", type=int, default=200, help="采样间隔 20–1000 ms，默认 200 ms")
    timing.add_argument("--timeout", type=int, default=120, help="任务超时 1–1800 秒，默认 120 秒")
    timing.add_argument(
        "--ack-timeout", type=int, default=10, help="退出后等待上报确认的上限，最多 60 秒，默认 10 秒"
    )
    timing.add_argument(
        "--quiet", type=float, default=0.3, help="静默期，默认 0.3 秒，须非负且小于 --ack-timeout"
    )

    advanced = parser.add_argument_group("回放与外部驱动")
    advanced.add_argument(
        "--replay", action="store_true", help="回放采集事件，不启动宿主，仅限 concurrent 和 complex"
    )
    advanced.add_argument("--driver", type=Path, help="可信驱动的可执行文件，按行输出 JSON 事件")
    advanced.add_argument("--command-json", help="仅限并发场景的 JSON 命令数组，须含独立参数 {prompt}")
    advanced.add_argument(
        "--pass-env", action="append", default=[], metavar="NAME", help="向外部驱动或命令传递环境变量名，可重复"
    )
    advanced.add_argument(
        "--claw-plugin", metavar="VERSION", help="OpenClaw 内置测试所需的 diagnostics-otel 版本"
    )
    advanced.add_argument("--dsh-live", action="store_true", help="为 DeepSeek Harness 外部驱动启用 live 配置")
    a = parser.parse_args()
    if a.detect or a.list_frameworks:
        for name, (binary, *signals) in TARGETS.items():
            status = package(binary) if name in SDK else shutil.which(binary)
            if name == "mcts-xgovernor":
                repo = os.getenv("BENCH_MCTS_REPO")
                status = (
                    "client found"
                    if repo and (Path(repo) / "testcases_union/res/xgovernor_client.py").is_file()
                    else None
                )
            print(
                name,
                "built-in" if name in SDK or name in CLI else "external driver",
                "replay" if name in PY_REPLAY | JS_REPLAY else "-",
                ",".join(signals),
                (status or "not detected") if a.detect else "",
                sep="\t",
            )
        sys.exit()
    global psutil
    import psutil

    a.framework = ALIASES.get(a.framework, a.framework)
    if a.framework not in TARGETS and a.framework != "langgraph":
        parser.error("unknown framework")
    preset = CONFIG["profiles"][a.profile]
    for k in ["scenario", "concurrency", "iterations", "warmup"]:
        if getattr(a, k) is None:
            setattr(a, k, preset[k])
    child = a.scenario in ("mixed", "subagent")
    if a.subagents is None:
        a.subagents = (preset["subagents"] or 2) if child else 0
    if a.reads is None:
        a.reads = 0 if a.scenario == "concurrent" else (preset["reads"] or (2 if child else 20))
    if (
        not 0 <= a.reads <= 50
        or (a.reads > 0) != (a.scenario != "concurrent")
        or not 0 <= a.subagents <= 8
        or child != (a.subagents > 0)
    ):
        parser.error("incompatible workload")
    if not re.fullmatch(r"[1-8](,[1-8])*", a.concurrency):
        parser.error("concurrency must be 1..8 or a comma-separated list")
    a.widths = list(dict.fromkeys(int(v) for v in a.concurrency.split(",")))
    if not all(1 <= v <= 8 and v * (1 + a.subagents) <= 40 for v in a.widths):
        parser.error("concurrency 1..8 and <=40 agents")
    if not (
        1 <= a.iterations <= 300
        and 0 <= a.warmup <= 10
        and 20 <= a.interval <= 1000
        and 1 <= a.timeout <= 1800
        and 0 <= a.quiet < a.ack_timeout <= 60
    ):
        parser.error("invalid limits")
    if a.replay and (
        a.driver or a.command_json or a.model == "real" or child or a.framework not in PY_REPLAY | JS_REPLAY
    ):
        parser.error(
            "replay requires a supported collector, concurrent or complex scenario, no external driver"
        )
    if a.command_json:
        cmd = json.loads(a.command_json)
        if (
            not isinstance(cmd, list)
            or not cmd
            or not all(isinstance(k, str) for k in cmd)
            or "{prompt}" not in cmd[1:]
            or a.driver
            or a.reads
        ):
            parser.error(
                "--command-json requires a concurrent argv array including {prompt}, without --driver"
            )
        a.command_json = cmd
        a.driver = Path(shutil.which(cmd[0]) or cmd[0])
    if a.pass_env and not a.driver:
        parser.error("--pass-env requires an external driver or command")
    if a.driver:
        a.driver = str(a.driver.resolve())
        if not Path(a.driver).is_file() or not os.access(a.driver, os.X_OK):
            parser.error("missing executable --driver")
    elif a.replay:
        a.model = "collector-replay"
        if a.framework in JS_REPLAY and not shutil.which("node"):
            parser.error("Node required for replay")
    elif a.framework in CLI:
        a.binary = shutil.which(a.binary or CLI[a.framework])
        if not a.binary:
            parser.error("framework CLI missing")
        if (
            a.framework == "mcts-xgovernor"
            and not (
                Path(os.getenv("BENCH_MCTS_REPO", "")) / "testcases_union/res/xgovernor_client.py"
            ).is_file()
        ):
            parser.error("set BENCH_MCTS_REPO to the MCTS source tree")
        if a.framework == "opencode":
            a.plugin = (
                Path(
                    os.getenv(
                        "OPENCODE_CONFIG_DIR",
                        Path(os.getenv("XDG_CONFIG_HOME", Path.home() / ".config")) / "opencode",
                    )
                )
                / "plugins/opencode-collector.js"
            )
            a.uploader = (
                Path(os.getenv("AGENT_INSIGHT_HOME", Path.home() / ".agent-insight"))
                / "opencode-uploader.cjs"
            )
            if not all(p.is_file() for p in [a.plugin, a.uploader]):
                parser.error("OpenCode collector or uploader missing")
        elif child or a.framework in ("xiaoo", "codex", "claude", "openclaw", "mcts-xgovernor") and a.reads:
            parser.error("scenario requires --driver")
    elif a.framework in SDK:
        if not package(SDK[a.framework]):
            parser.error("SDK missing")
        if child:
            parser.error("subagent validation requires --driver")
    else:
        parser.error("supply an isolated --driver for this framework")
    if a.model == "real":
        if a.framework not in ("opencode", "pi-agent") or a.driver or a.reads:
            parser.error("real model: concurrent OpenCode or Pi only")
        a.model_url = url(os.environ["BENCH_MODEL_BASE_URL"])
        a.model_id = os.environ["BENCH_MODEL_ID"]
        a.model_key = os.environ["BENCH_MODEL_KEY"]
    a.dest = url(os.environ["AGENT_INSIGHT_PLATFORM_URL"])
    if a.dest.path not in ("", "/"):
        parser.error("platform URL must be origin")
    a.token = os.environ["AGENT_INSIGHT_CAPTURE_TOKEN"]
    if not a.token.strip():
        parser.error("empty token")
    if a.driver:
        a.model = "external"
    if a.framework == "openclaw" and not a.driver and not a.claw_plugin:
        parser.error("set --claw-plugin VERSION for the isolated official install")
    a.cores = psutil.cpu_count() or 1
    a.memory = psutil.virtual_memory().total
    return a


METRICS = {
    "durationMs": ("平均执行时延", "ms"),
    "p95Ms": ("P95 执行时延", "ms"),
    "firstTextMs": ("首次文本输出", "ms"),
    "cpuPct": ("平均 CPU", "%"),
    "memoryPct": ("峰值内存", "%"),
    "diskPct": ("磁盘新增占用", "%"),
    "successPct": ("任务成功率", "%"),
}


def mean(items):
    return statistics.fmean(items) if items and None not in items else None


def summary(groups):
    """Pair tasks by lane. Shared resources are paired at whole-wave granularity."""
    counts = {k: 0 for k in ARMS}
    pairs = {k: [] for k in ARMS}
    resources = {k: [] for k in ARMS}
    total = 0
    for wave in groups:
        valid = True
        for left, right in zip(*(wave[k]["samples"] for k in ARMS), strict=True):
            total += 1
            for k, s in zip(ARMS, (left, right)):
                counts[k] += int(s["success"])
            if left["success"] and right["success"]:
                pairs["baseline"].append(left)
                pairs["full"].append(right)
            else:
                valid = False
        if valid:
            for k in ARMS:
                resources[k].append(wave[k])

    def values(k):
        times = sorted(s["durationMs"] for s in pairs[k])
        first = mean([s["firstTextMs"] for s in pairs[k]])
        windows = resources[k]
        result = {
            "durationMs": mean(times),
            "p95Ms": times[math.ceil(0.95 * len(times)) - 1] if len(times) >= 20 else None,
            "firstTextMs": first,
            "successPct": 100 * counts[k] / total,
        }
        result["cpuPct"] = mean([w["cpuPct"] for w in windows])
        for name in ("memoryPct", "diskPct"):
            vals = [w[name] for w in windows]
            result[name] = max(vals) if vals and None not in vals else None
        return result

    left, right = map(values, ARMS)
    rows = []
    for key, (label, unit) in METRICS.items():
        x, y = left[key], right[key]
        delta = None if x is None or y is None else y - x
        rows.append(
            {
                "metric": f"{label} ({unit})",
                "baseline": x,
                "full": y,
                "delta": delta,
                "changePct": 100 * delta / x if x and delta is not None else None,
            }
        )
    return {
        "attempts": total,
        "paired": len(pairs["full"]),
        "pairedWaves": len(resources["full"]),
        "metrics": rows,
    }


def identity(a):
    if a.replay:
        return {"execution": "collector-replay"}
    if a.driver:
        return {
            "execution": "external",
            "driverSha256": hashlib.sha256(Path(a.driver).read_bytes()).hexdigest(),
        }
    if a.framework == "mcts-xgovernor":
        return {
            "nodeVersion": subprocess.check_output([a.binary, "--version"], text=True).strip(),
            "mctsClientSha256": hashlib.sha256(
                (Path(os.environ["BENCH_MCTS_REPO"]) / "testcases_union/res/xgovernor_client.py").read_bytes()
            ).hexdigest(),
        }
    if a.framework in SDK:
        return {"version": package(SDK[a.framework])}
    meta = {"clawPlugin": a.claw_plugin} if a.framework == "openclaw" else {}
    with tempfile.TemporaryDirectory() as temp, contextlib.suppress(OSError, subprocess.TimeoutExpired):
        result = subprocess.run(
            [a.binary, "--version"],
            env={"HOME": temp, "PATH": os.environ["PATH"]},
            cwd=temp,
            timeout=8,
            capture_output=True,
            check=False,
        )
        match = re.search(rb"\d+\.\d+\.\d+[a-zA-Z0-9.-]*", result.stdout)
        if match:
            meta["version"] = match[0].decode()
    if a.framework == "opencode":
        for label, file in [("collector", a.plugin), ("uploader", a.uploader)]:
            meta[label + "Sha256"] = hashlib.sha256(file.read_bytes()).hexdigest()
    return meta


def report(out, meta, waves, state):
    dataset = {"meta": meta, "state": state, "waves": waves, "summary": {}}
    lines = [
        f"# {meta['framework']} 采集器压测",
        "",
        f"{state} · {meta['scenario']} · {meta['model']} · {meta['system']} · {meta['cores']} 核 · {meta['memoryMiB']:.0f} MiB",
        "",
        "时延使用成功配对样本。资源按整轮配对，CPU 为各轮均值，内存、磁盘取峰值。百分比指标的变化量为百分点。P95 至少需要 20 对。",
        "",
    ]
    lines.extend(
        [
            f"正式 {meta['iterations']} 轮，预热 {meta['warmup']} 轮，每个任务 {meta['subagents']} 个子 Agent，每个执行者读取 {meta['reads']} 个文件。采样间隔 {meta['interval']} ms。",
            "",
        ]
    )
    if meta["model"] == "collector-replay":
        lines.extend(["仅回放合成事件，未启动框架。首次文本为回放程序输出，不能推断真实用户时延。", ""])

    def fmt(x, unit):
        if x is None:
            return "—"
        return f"{x:.6g}{unit}" if unit == "%" else f"{x:.6g} {unit}"

    with (out / "summary.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["concurrency", "paired", "metric", "baseline", "full", "delta", "changePct"])
        for width in sorted({w["width"] for w in waves}):
            group = [w for w in waves if w["width"] == width]
            info = summary(group)
            dataset["summary"][str(width)] = info
            lines.extend(
                [
                    f"## 并发 {width} · 配对 {info['paired']}/{info['attempts']} · 有效资源轮次 {info['pairedWaves']}/{len(group)}",
                    "",
                    "|指标|未加载|完整上报|变化量|相对变化率|",
                    "|---|---:|---:|---:|---:|",
                ]
            )
            for (label, unit), row in zip(METRICS.values(), info["metrics"], strict=True):
                writer.writerow([width, info["paired"], *row.values()])
                delta_unit = "个百分点" if unit == "%" else unit
                lines.append(
                    f"|{label}|{fmt(row['baseline'], unit)}|{fmt(row['full'], unit)}|"
                    f"{fmt(row['delta'], delta_unit)}|{fmt(row['changePct'], '%')}|"
                )
            lines.append("")
            for arm in ARMS:
                samples = [s for w in group for s in w[arm]["samples"]]
                errors = sorted({s["error"] for s in samples if s["error"]})
                lines.append(
                    f"- {arm} · 上报 {sum(s['uploadRequests'] for s in samples)} 次 · 确认 {sum(s['acknowledged'] for s in samples)} 次 · 峰值 RSS {max(w[arm]['rssMiB'] for w in group):.2f} MiB · 磁盘新增峰值 {max(w[arm]['diskMiB'] for w in group):.3f} MiB · 错误 {', '.join(errors) or '无'}"
                )
            lines.append("")
    dump(out / "samples.json", dataset)
    (out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    a = args()
    # Serialize frameworks using the same checkout. Agent concurrency is per wave.
    with open(__file__, "rb") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("another framework is already running") from None
        return execute(a)


def execute(a):
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: CANCEL.set())
    out = (a.output or Path(f"collector-{a.framework}-{time.strftime('%Y%m%d-%H%M%S')}")).resolve()
    out.mkdir(parents=True, exist_ok=False)
    meta = {
        k: getattr(a, k)
        for k in (
            "framework",
            "model",
            "scenario",
            "profile",
            "iterations",
            "warmup",
            "widths",
            "subagents",
            "reads",
            "cores",
            "interval",
            "timeout",
            "ack_timeout",
            "quiet",
        )
    }
    meta.update(memoryMiB=a.memory / 2**20, system=platform.platform(), target=a.dest.hostname, **identity(a))
    waves = []
    state = "interrupted"
    print("Output:", out, flush=True)
    try:
        failures = False
        for width in a.widths:
            for n in range(-a.warmup, a.iterations):
                if CANCEL.is_set():
                    raise KeyboardInterrupt
                ids = ["PERF_OK_" + secrets.token_hex(6) for _ in range(width)]
                wave = {"width": width, "round": n + 1}
                for arm in ARMS[:: (-1 if n % 2 else 1)]:
                    if CANCEL.is_set():
                        raise KeyboardInterrupt
                    m = measure(a, arm, width, ids)
                    errors = [s["error"] for s in m["samples"] if s["error"]]
                    print(a.framework, width, "warmup" if n < 0 else n + 1, arm, errors or "ok", flush=True)
                    wave[arm] = m
                    if errors and n >= 0:
                        failures = True
                if n >= 0:
                    waves.append(wave)
                    report(out, meta, waves, "running")
        state = "failed" if failures else "completed"
        return 2 if failures else 0
    finally:
        report(out, meta, waves, state)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except (KeyError, ValueError, OSError, ImportError, subprocess.SubprocessError) as e:
        print(
            "Benchmark failed:",
            type(e).__name__,
            str(e)[:180] if not isinstance(e, subprocess.SubprocessError) else "check prerequisites",
            file=sys.stderr,
        )
        sys.exit(1)
