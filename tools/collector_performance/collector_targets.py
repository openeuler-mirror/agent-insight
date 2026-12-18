"""Prepare isolated collector inputs and commands. No writes to the active framework configuration."""

import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNTIMES = Path(
    os.getenv("INSIGHT_RUNTIME_ROOT", HERE.parents[1] / "extensions/observation/agent-runtimes")
).resolve()
SDK = {
    "langchain": "langchain-core",
    "langgraph": "langgraph",
    "autogen": "autogen-agentchat",
    "llamaindex": "llama-index-core",
}
CLI = {
    "mcts-xgovernor": "node",
    "openclaw": "openclaw",
    "codex": "codex",
    "claude": "claude",
    "opencode": "opencode",
    "pi-agent": "pi",
    "qwencode": "qwen",
    "xiaoo": "xiaoo",
}
ALIASES = {
    "jiuwenswarm": "jiuwen",
    "openjiuwen": "jiuwen",
    "pi": "pi-agent",
    "claude-code": "claude",
    "qwen-code": "qwencode",
}
PY_REPLAY = {"hermes", "xiaoo", "jiuwen", "qwenpaw"}
JS_REPLAY = {"trae", "qoder", "workbuddy", "deepseek-harness"}
CONFIG = json.loads((HERE / "collector_performance.json").read_text())
TARGETS = CONFIG["frameworks"]


def dump(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def driver_environment(lane, env, endpoint, trace):
    """Stage collector inputs in the lane only. Never reconfigure a user's daemon or IDE."""
    fw = lane.args.framework
    root = lane.root
    insight = root / "insight"
    key = lane.key
    env.update(
        BENCH_FRAMEWORK=fw,
        BENCH_VARIANT=lane.arm,
        BENCH_SCENARIO=lane.args.scenario,
        BENCH_ID=lane.answer,
        BENCH_CHILDREN=str(lane.children),
        BENCH_READS=str(lane.reads),
        BENCH_PROMPT=lane.prompt,
        BENCH_RUNTIME=str(RUNTIMES / fw),
        BENCH_WORKSPACE=str(lane.cwd),
    )
    for name, variable in {
        "jiuwen": "JIUWENSWARM_DATA_DIR",
        "qwenpaw": "QWENPAW_WORKING_DIR",
        "hermes": "HERMES_HOME",
        "deepseek-harness": "DSH_HOME",
        "trae": "AGENT_INSIGHT_TRAE_USER_DATA_DIR",
    }.items():
        if fw == name:
            d = root / "home" / ("." + name)
            d.mkdir()
            env[variable] = str(d)
    if not lane.full:
        return
    env.update(
        OTEL_EXPORTER_OTLP_ENDPOINT=trace[:-10], OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20" + key
    )
    if fw == "codeagent":
        env.update(
            CODEAGENT3_ENABLE_TELEMETRY="1",
            OTEL_EXPORTER_OTLP_PROTOCOL="http/json",
            OTEL_EXPORTER_OTLP_LOGS_PROTOCOL="http/json",
        )
    elif fw == "dify":
        env.update(
            ENABLE_OTEL="true",
            OTEL_EXPORTER_TYPE="otlp",
            OTEL_EXPORTER_OTLP_PROTOCOL="http",
            OTLP_BASE_ENDPOINT=trace[:-10],
            OTLP_TRACE_ENDPOINT=trace,
            OTLP_METRIC_ENDPOINT=trace[:-6] + "metrics",
            OTLP_API_KEY=key,
            OTEL_SAMPLING_RATE="1.0",
            DIFY_AGENT_TRAJECTORY_INCLUDE_CONTENT="true",
            DIFY_AGENT_TRAJECTORY_ENABLED="true",
            DIFY_AGENT_TRAJECTORY_OTLP_TRACES_ENDPOINT=trace,
            DIFY_AGENT_TRAJECTORY_OTLP_HEADERS=json.dumps({"Authorization": "Bearer " + key}),
        )
    elif fw == "jiuwen":
        d = Path(env["JIUWENSWARM_DATA_DIR"]) / "extensions/agent-insight-observability"
        d.mkdir(parents=True)
        for name in ("extension.py", "extension.yaml"):
            shutil.copyfile(RUNTIMES / fw / name, d / name)
        dump(d / "capture.json", {"endpoint": trace, "token": key})
        env.update(OTEL_ENABLED="true", EXTENSION_DIRS=str(d.parent))
    elif fw == "hermes":
        d = Path(env["HERMES_HOME"]) / "plugins/agent_insight_hermes"
        d.mkdir(parents=True)
        for name in ("__init__.py", "plugin.yaml"):
            shutil.copyfile(RUNTIMES / fw / name, d / name)
        dump(d / "capture.json", {"endpoint": trace, "api_key": key, "insight_home": str(insight)})
    elif fw == "qwenpaw":
        subprocess.run(
            [sys.executable, "-B", "-m", "qwenpaw_insight.cli", "install", "--require-credentials"],
            env=env,
            cwd=RUNTIMES / fw,
            check=True,
            timeout=20,
            stdout=subprocess.DEVNULL,
        )
    elif fw == "qoder":
        env.update(
            AGENT_INSIGHT_HOST=endpoint,
            AGENT_INSIGHT_QODER_PRODUCT="cli",
            AGENT_INSIGHT_QODER_SPOOL_DIR=str(insight / "qoder-spool"),
        )
    elif fw == "trae":
        env["AGENT_INSIGHT_TRAE_CONFIG_DIR"] = str(root / "home/.trae-cn")
        dump(insight / "trae-connection.json", {"endpoint": trace, "apiKey": key})
    elif fw == "workbuddy":
        dest = insight / "workbuddy.json"
        dump(dest, {"endpoint": trace, "apiKey": key})
        env["BENCH_WORKBUDDY_CONFIG"] = str(dest)
    elif fw == "deepseek-harness":
        env["AGENT_INSIGHT_DSH_CAPTURE"] = json.dumps(
            {"endpoint": trace[:-6] + "logs", "token": key, "live": lane.args.dsh_live}
        )
    elif fw == "actrail":
        dest = insight / "exporter.toml"
        dest.write_text(
            f'endpoint = "{trace}"\nallow_insecure = true\nencoding = "protobuf"\ncompression = "none"\nattribute_mode = "full"\nbatch_timeout_ms = 1000\n\n[[headers]]\nname = "Authorization"\nvalue = "Bearer {key}"\n\n[action_kinds]\ndefault = false\n"agent.invocation" = true\n"llm.call" = true\n"llm.tool_call" = true\n'
        )
        env["BENCH_ACTRAIL_EXPORTER"] = str(dest)


def program(lane, env):
    a = lane.args
    fw = a.framework
    root = lane.root
    endpoint = lane.relay.origin
    trace = endpoint + lane.base + "traces"
    if lane.full:
        env.update(
            AGENT_INSIGHT_HOME=str(root / "insight"),
            AGENT_INSIGHT_CAPTURE_TOKEN=lane.key,
            AGENT_INSIGHT_API_KEY=lane.key,
            AGENT_INSIGHT_PLATFORM_URL=endpoint,
            AGENT_INSIGHT_OTLP_TRACES_URL=trace,
            AGENT_INSIGHT_OTLP_ENDPOINT=trace,
            AGENT_INSIGHT_TRACE_ENDPOINT=trace,
        )
        for signal_name in lane.signals:
            prefix = "OTEL_EXPORTER_OTLP_" + signal_name.upper()
            env[prefix + "_ENDPOINT"] = endpoint + lane.base + signal_name
            env[prefix + "_HEADERS"] = "Authorization=Bearer%20" + lane.key
            env[prefix + "_PROTOCOL"] = "http/protobuf"
    if a.driver or a.replay:
        driver_environment(lane, env, endpoint, trace)
        if a.replay:
            if fw in PY_REPLAY:
                return [sys.executable, "-B", str(HERE / "collector_workload.py"), "replay"]
            cmd = ["node"]
            if fw == "trae":
                loader = RUNTIMES.parents[2] / "node_modules/tsx/dist/loader.mjs"
                if not loader.is_file():
                    raise ValueError("TRAE replay needs repository tsx")
                cmd += ["--import", str(loader)]
            return cmd + [str(HERE / "collector_replay.mjs")]
        for k in a.pass_env:
            if k.startswith(("AGENT_INSIGHT_", "OTEL_", "BENCH_", "OTLP_")) or k in env:
                raise ValueError("reserved environment key")
            env[k] = os.environ[k]
        if a.command_json:
            return [a.driver] + [lane.prompt if arg == "{prompt}" else arg for arg in a.command_json[1:]]
        return [a.driver]
    if fw in SDK:
        return [
            sys.executable,
            "-B",
            str(HERE / "collector_workload.py"),
            fw,
            lane.arm,
            lane.answer,
            str(lane.reads),
            str(RUNTIMES),
        ]
    if fw == "opencode":
        config = root / "config/opencode"
        env.update(
            OPENCODE_TEST_HOME=env["HOME"],
            OPENCODE_CONFIG_DIR=str(config),
            OPENCODE_CONFIG=str(config / "opencode.json"),
            OPENCODE_DISABLE_PROJECT_CONFIG="true",
            OPENCODE_CONFIG_PROJECT_DISABLE="true",
            OPENCODE_DISABLE_CLAUDE_CODE="true",
            OPENCODE_DISABLE_MODELS_FETCH="true",
            OPENCODE_DISABLE_AUTOUPDATE="1",
            PROJECT_ID="default",
        )
        perms = [{"action": "*", "resource": "*", "effect": "deny"}] + [
            {"action": action, "resource": "*", "effect": "allow"} for action in ["read", "task", "subagent"]
        ]
        dump(
            config / "opencode.json",
            {
                "model": "fixture/test",
                "providers": {
                    "fixture": {
                        "package": "@opencode/ai/providers/openai-compatible",
                        "settings": {"baseURL": endpoint + "/v1", "apiKey": lane.key},
                        "models": {"test": {"name": "Test", "limit": {"context": 65536, "output": 8192}}},
                    }
                },
                "permissions": perms,
            },
        )
        if lane.full:
            (config / "plugins").mkdir()
            shutil.copyfile(a.plugin, config / "plugins/opencode-collector.js")
            shutil.copyfile(a.uploader, root / "insight/opencode-uploader.cjs")
        return [
            a.binary,
            "run",
            "--standalone",
            "--format",
            "json",
            "--session",
            "ses_" + secrets.token_hex(13),
            "--model",
            "fixture/test",
            "--title",
            "Collector benchmark",
            lane.prompt,
        ]
    if fw == "pi-agent":
        d = root / "home/.pi/agent"
        dump(
            d / "models.json",
            {
                "providers": {
                    "fixture": {
                        "baseUrl": endpoint + "/v1",
                        "api": "openai-completions",
                        "apiKey": lane.key,
                        "models": [{"id": "test", "name": "test"}],
                    }
                }
            },
        )
        env.update(PI_CODING_AGENT_DIR=str(d), PI_SKIP_VERSION_CHECK="1")
        cmd = [
            a.binary,
            "-p",
            "--mode",
            "json",
            "--provider",
            "fixture",
            "--model",
            "test",
            "--tools",
            "read",
            "--no-extensions",
        ]
        if lane.full:
            ext = root / "insight/plugins/pi-agent"
            shutil.copytree(RUNTIMES / fw, ext)
            dump(ext / "config.json", {"endpoint": trace, "apiKey": lane.key, "uploadIntervalMs": 1000})
            cmd += ["-e", str(ext / "extensions/pi-agent-insight.ts")]
        return cmd + [lane.prompt]
    if fw == "qwencode":
        dump(
            root / "home/.qwen/settings.json",
            {
                "telemetry": {
                    "enabled": lane.full,
                    "target": "local",
                    "otlpProtocol": "http",
                    "otlpEndpoint": endpoint + lane.base.removesuffix("v1/"),
                },
                "security": {"auth": {"selectedType": "openai"}},
            },
        )
        env.update(
            OPENAI_API_KEY=lane.key,
            OPENAI_BASE_URL=endpoint + "/v1",
            OPENAI_MODEL="test",
            QWEN_TELEMETRY_ENABLED=str(lane.full).lower(),
            QWEN_NO_AUTO_UPDATE="1",
        )
        if lane.full:
            env.update(
                QWEN_TELEMETRY_OTLP_PROTOCOL="http",
                QWEN_TELEMETRY_OTLP_TRACES_ENDPOINT=trace,
                QWEN_TELEMETRY_OTLP_LOGS_ENDPOINT=trace[:-6] + "logs",
                QWEN_TELEMETRY_INCLUDE_SENSITIVE_SPAN_ATTRIBUTES="true",
                OTEL_SERVICE_NAME="qwencode",
            )
        return [
            a.binary,
            "--auth-type",
            "openai",
            "-m",
            "test",
            "--output-format",
            "stream-json",
            "-p",
            lane.prompt,
        ]
    if fw == "mcts-xgovernor":
        repo = Path(os.environ["BENCH_MCTS_REPO"]).resolve()
        if not (repo / "testcases_union/res/xgovernor_client.py").is_file():
            raise ValueError("invalid MCTS repository")
        env["XGOVERNOR_BASE_URL"] = endpoint
        command = [
            sys.executable,
            "-B",
            str(HERE / "collector_workload.py"),
            fw,
            lane.arm,
            lane.answer,
            "0",
            str(repo),
        ]
        if lane.full:
            cfg = root / "insight/collectors/mcts-xgovernor-otlp/config.json"
            dump(cfg, {"version": 2, "otlpEndpoint": trace, "apiKey": lane.key})
            command = [
                a.binary,
                str(RUNTIMES / fw / "run.cjs"),
                "--strict",
                "--upstream",
                endpoint,
                "--",
                *command,
            ]
        return command
    if fw == "openclaw":
        import socket

        gateway_key = secrets.token_hex(24)
        d = root / "home/.openclaw"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env.update(
            OPENCLAW_HOME=env["HOME"],
            OPENCLAW_STATE_DIR=str(d),
            OPENCLAW_CONFIG_PATH=str(d / "openclaw.json"),
            OPENCLAW_GATEWAY_PORT=str(port),
            OPENCLAW_GATEWAY_TOKEN=gateway_key,
            OPENCLAW_DISABLE_BONJOUR="1",
            OPENCLAW_SKIP_CHANNELS="1",
            OPENCLAW_SKIP_BROWSER_CONTROL_SERVER="1",
        )
        config = {
            "gateway": {
                "mode": "local",
                "bind": "loopback",
                "port": port,
                "auth": {"mode": "token", "token": gateway_key},
            },
            "agents": {
                "defaults": {
                    "model": {"primary": "fixture/test"},
                    "workspace": str(lane.cwd),
                    "skipBootstrap": True,
                }
            },
            "models": {
                "providers": {
                    "fixture": {
                        "baseUrl": endpoint + "/v1",
                        "apiKey": lane.key,
                        "api": "openai-completions",
                        "models": [{"id": "test", "name": "test", "contextWindow": 65536, "maxTokens": 4096}],
                    }
                }
            },
            "tools": {"deny": ["group:runtime", "group:fs", "group:automation", "group:web"]},
        }
        if lane.full:
            # The gateway only exposes diagnostics to officially installed plugins.
            if not a.claw_plugin:
                raise ValueError(
                    "pass --claw-plugin VERSION to install matching OTel plugin in temporary HOME"
                )
            if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", a.claw_plugin):
                raise ValueError("invalid plugin version")
            subprocess.run(
                [a.binary, "plugins", "install", "@openclaw/diagnostics-otel@" + a.claw_plugin],
                env=env,
                cwd=lane.cwd,
                check=True,
                stdout=subprocess.DEVNULL,
                timeout=180,
            )
            config.update(
                plugins={"allow": ["diagnostics-otel"], "entries": {"diagnostics-otel": {"enabled": True}}},
                diagnostics={
                    "enabled": True,
                    "otel": {
                        "enabled": True,
                        "endpoint": trace[:-10],
                        "tracesEndpoint": trace,
                        "protocol": "http/protobuf",
                        "serviceName": "openclaw",
                        "traces": True,
                        "metrics": False,
                        "logs": False,
                        "flushIntervalMs": 500,
                        "headers": {"Authorization": "Bearer " + lane.key},
                    },
                },
            )
        dump(d / "openclaw.json", config)
        lane.helper = subprocess.Popen(
            [a.binary, "gateway", "run"],
            cwd=lane.cwd,
            env=env,
            start_new_session=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        for _ in range(300):
            if lane.helper.poll() is not None:
                raise ValueError("gateway exited")
            try:
                with socket.create_connection(("127.0.0.1", port), 0.15):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            raise ValueError("gateway not ready")
        return [a.binary, "agent", "--session-id", secrets.token_hex(12), "--json", "--message", lane.prompt]
    if fw == "claude":
        env.update(
            ANTHROPIC_BASE_URL=endpoint,
            ANTHROPIC_API_KEY=lane.key,
            DISABLE_AUTOUPDATER="1",
            DISABLE_ERROR_REPORTING="1",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
        )
        if lane.full:
            env.update(
                CLAUDE_CODE_ENABLE_TELEMETRY="1",
                OTEL_LOGS_EXPORTER="otlp",
                OTEL_LOG_USER_PROMPTS="1",
                OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf",
                OTEL_METRICS_EXPORTER="none",
                OTEL_LOGS_EXPORT_INTERVAL="100",
            )
        return [
            a.binary,
            "-p",
            "--verbose",
            "--output-format",
            "stream-json",
            "--tools",
            "",
            "--no-session-persistence",
            lane.prompt,
        ]
    if fw == "codex":
        import socket

        d = root / "home/.codex"
        d.mkdir()
        env.update(CODEX_HOME=str(d), BENCH_LOCAL_KEY=lane.key)
        (d / "config.toml").write_text(
            'model_provider="fixture"\nmodel="test"\n[model_providers.fixture]\nname="fixture"\nwire_api="responses"\nenv_key="BENCH_LOCAL_KEY"\nbase_url="'
            + endpoint
            + '/v1"\n'
        )
        if lane.full:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            subprocess.run(
                [
                    "node",
                    str(RUNTIMES / fw / "collector/install.cjs"),
                    "--no-start",
                    "--home",
                    env["HOME"],
                    "--relay-port",
                    str(port),
                ],
                env=env,
                cwd=lane.cwd,
                check=True,
                stdout=subprocess.DEVNULL,
                timeout=15,
            )
            cd = root / "insight/collectors/codex"
            env["AGENT_INSIGHT_CODEX_CONFIG"] = str(cd / "config.json")
            lane.helper = subprocess.Popen(
                ["node", str(cd / "relay.cjs")],
                env=env,
                cwd=lane.cwd,
                start_new_session=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            for _ in range(100):
                try:
                    with socket.create_connection(("127.0.0.1", port), 0.15):
                        break
                except OSError:
                    time.sleep(0.03)
            else:
                raise ValueError("Codex relay not ready")
        return [a.binary, "exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", lane.prompt]
    if fw == "xiaoo":
        if lane.full:
            import base64

            source = RUNTIMES / fw
            script = "import runpy,sys;runpy.run_path(sys.argv[1])['install'](sys.argv[2])"
            subprocess.run(
                [
                    sys.executable,
                    "-B",
                    "-c",
                    script,
                    str(source / "install.py"),
                    base64.b64encode((source / "collector.py").read_bytes()).decode(),
                ],
                env=env,
                cwd=lane.cwd,
                stdout=subprocess.DEVNULL,
                check=True,
            )
        modern = subprocess.run(
            [a.binary, "--cli", "run", "--help"],
            cwd=lane.cwd,
            env=env,
            capture_output=True,
            timeout=6,
            check=False,
        )
        if modern.returncode == 0 and b"--api-base" in modern.stdout:
            return [
                a.binary,
                "--cli",
                "run",
                "--provider",
                "openai",
                "--model",
                "test",
                "--api-base",
                endpoint + "/v1",
                "--api-key",
                lane.key,
                "--no-tools",
                "--prompt",
                lane.prompt,
            ]
        return [
            a.binary,
            "run",
            "--provider",
            "openai",
            "--model",
            "test",
            "--api-base",
            endpoint + "/v1",
            "--api-key",
            lane.key,
            "--no-tools",
            "--prompt",
            lane.prompt,
        ]
    raise ValueError("driver required")
