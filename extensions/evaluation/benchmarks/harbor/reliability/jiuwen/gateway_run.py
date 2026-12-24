"""Run one personal JiuwenSwarm turn with the reliability Rail on the sandbox Gateway."""
import asyncio
import json
import os
from pathlib import Path
import signal
import shutil
import socket
import subprocess
import sys
import time

HOST, PORT = "127.0.0.1", 19001
MODE = "code.normal"
PLUGIN = "reliability-hook"


def install_plugin(data_dir):
    """Register only the Rail staged for this Trial in its isolated workspace."""
    plugins = Path(data_dir) / "agent" / "workspace" / "plugins" / "plugin_packages"
    source = Path(__file__).with_name(PLUGIN)
    shutil.copytree(source, plugins / "local" / PLUGIN)
    registry = plugins / "marketplace.json"
    data = json.loads(registry.read_text()) if registry.exists() else {"plugins": []}
    data["plugins"] = [entry for entry in data["plugins"] if entry.get("id") != PLUGIN]
    data["plugins"].append({"id": PLUGIN, "source": "local", "installed": True})
    registry.write_text(json.dumps(data), encoding="utf-8")


def wait_for_gateway(service, timeout=60):
    """Wait for loopback readiness without connecting to any external Gateway."""
    deadline = time.monotonic() + timeout
    while service.poll() is None and time.monotonic() < deadline:
        try:
            with socket.create_connection((HOST, PORT), timeout=0.5):
                return True
        except OSError:
            time.sleep(0.5)
    return False


async def converse(instruction, session_id, request_id, mcp_servers):
    """Return a terminal Gateway result for this isolated session."""
    from websockets.legacy.client import connect

    workspace = os.getcwd()
    params = {
        "session_id": session_id, "content": instruction, "query": instruction,
        "mode": MODE, "cwd": workspace, "project_dir": workspace, "trusted_dirs": [workspace],
        "supports_user_interaction": False, "agent_ref": {"mode": MODE, "id": "default"},
        "plugin_names": [] if os.getenv("INSIGHT_BENCHMARK_SKILL") else [PLUGIN], "mcp_server_names": mcp_servers,
    }
    async with connect(f"ws://{HOST}:{PORT}/tui", max_size=16 * 1024 * 1024,
                       ping_interval=20, ping_timeout=120) as ws:
        ack = json.loads(await asyncio.wait_for(ws.recv(), timeout=15))
        if ack.get("event") != "connection.ack":
            raise RuntimeError("JiuwenSwarm Gateway did not acknowledge the session")
        await ws.send(json.dumps({"type": "req", "id": request_id, "method": "chat.send",
                                  "is_stream": True, "params": params}, ensure_ascii=False))
        return await wait_for_turn(ws, session_id, request_id)


async def wait_for_turn(ws, session_id, request_id, finish_timeout=30):
    """Keep the socket open after the answer until the Gateway finishes this request."""
    from websockets.exceptions import ConnectionClosed

    loop = asyncio.get_running_loop()
    frames = aiter(ws)
    deadline = None
    answer = None
    proof = None
    if selection := os.getenv("INSIGHT_BENCHMARK_SKILL"):
        from benchmark_skill import SessionReads
        proof = SessionReads(json.loads(selection))
    while True:
        try:
            if deadline is None:
                raw = await anext(frames)
            else:
                raw = await asyncio.wait_for(anext(frames), deadline - loop.time())
        except (StopAsyncIteration, ConnectionClosed):
            break
        except TimeoutError:
            if deadline is None:
                raise
            return {"status": "failed", "answer": answer, "error": {"code": "GATEWAY_COMPLETION_TIMEOUT"}}
        frame = json.loads(raw)
        payload = frame.get("payload") or {}
        if frame.get("type") == "res" and frame.get("id") == request_id and frame.get("ok") is False:
            return {"status": "failed", "error": {"code": "GATEWAY_CHAT_FAILED"}}
        if payload.get("session_id") != session_id:
            continue
        if any(value is not None and value != request_id
               for value in (payload.get("request_id"), frame.get("request_id"))):
            continue
        event = payload.get("event_type") or frame.get("event")
        if proof:
            proof.observe(event, payload)
        if (event in ("chat.error", "runtime.error", "team.error")
                or frame.get("event") in ("chat.error", "runtime.error")
                or (event == "chat.final" and payload.get("error"))):
            return {"status": "failed", "error": {"code": "GATEWAY_CHAT_FAILED"}}
        if event == "chat.final":
            answer = payload.get("content", "")
            if deadline is None:
                deadline = loop.time() + finish_timeout
        if (event == "chat.processing_status" and payload.get("request_id") == request_id
                and payload.get("is_processing") is False and payload.get("is_complete") is True):
            if deadline is not None:
                if proof:
                    return {"status": "completed", "answer": answer, "loaded": proof.result()}
                return {"status": "completed"}
            break
    if deadline is not None:
        return {"status": "failed", "answer": answer, "error": {"code": "GATEWAY_COMPLETION_MISSING"}}
    return {"status": "failed", "error": {"code": "NO_RESULT"}}


def wait_for_trace(ready, timeout=6):
    """Allow one OTLP export interval before tearing down the Trial Gateway."""
    deadline = time.monotonic() + timeout
    while not ready.is_file() and time.monotonic() < deadline:
        time.sleep(0.1)


def main():
    """Start and stop the sandbox Gateway and print one machine-readable result."""
    data = json.load(sys.stdin)
    if not os.getenv("INSIGHT_BENCHMARK_SKILL"):
        install_plugin(os.environ["JIUWENSWARM_DATA_DIR"])
    runtime_bin = Path(sys.executable).parent
    env = {**os.environ, "PATH": os.pathsep.join((str(runtime_bin), os.environ.get("PATH", "")))}
    with Path(sys.argv[1]).open("w", encoding="utf-8") as log:
        service = subprocess.Popen([str(runtime_bin / "jiuwenswarm-start"), "app"],
                                   env=env, stdout=log, stderr=subprocess.STDOUT,
                                   stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            if wait_for_gateway(service):
                result = asyncio.run(converse(data["input"], data["session_id"], data["request_id"], data["mcp"]))
                if result["status"] == "completed" and data.get("trace_ready"):
                    wait_for_trace(Path(data["trace_ready"]))
            else:
                result = {"status": "failed", "error": {"code": "GATEWAY_NOT_READY"}}
        except (OSError, RuntimeError, ValueError, TimeoutError) as error:
            print(f"JiuwenSwarm Gateway failed: {type(error).__name__}", file=sys.stderr)
            result = {"status": "failed", "error": {"code": "GATEWAY_CONNECTION_FAILED"}}
        finally:
            try:
                os.killpg(service.pid, signal.SIGTERM)
                service.wait(timeout=8)
            except ProcessLookupError:
                pass
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(service.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                service.wait()
    print(json.dumps({**result, "type": "result", "request_id": data["request_id"], "session_id": data["session_id"]}))
    return int(result["status"] != "completed")


if __name__ == "__main__":
    sys.exit(main())
