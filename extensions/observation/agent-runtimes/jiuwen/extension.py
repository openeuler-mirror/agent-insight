# coding: utf-8
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""agent-insight observability extension for JiuwenSwarm.

零代码接入 agent-insight 观测。把 jiuwenswarm 的 ``telemetry`` 配置（config.yaml 的
``telemetry:`` 段，或环境变量）接到 agent-core 内建的 OTLP exporter 上：一旦启用，
运行时产生的 agent / LLM / tool span 会自动推到 agent-insight 的 OTLP 摄入端点，
无需在业务代码里写任何 init_observability。

加载机制
--------
jiuwenswarm 的 ExtensionLoader 在 **agentserver 启动时**（``app_agentserver.py`` →
``ExtensionManager.load_all_extensions()``）import 本文件并调用模块级
``register_extensions(registry)``（见 ``jiuwenswarm/extensions/loader.py``——loader
只调 register_extensions，不调 BaseExtension.initialize）。agentserver 正是跑
``Runner`` 的进程，所以我们在 register_extensions 里调一次 init_observability，
就能把 OtelCallbackHandler 挂到 ``Runner.callback_framework`` 上，覆盖之后所有 run。

安装器将项目 OTLP 地址和个人 Key 保存到扩展的 capture.json。
企业实验按已注册的会话路由上报，其余会话从 capture.json 读取地址和凭据。已开始的会话保持原目标。
手动部署中缺少此文件时，仍可按宿主原有 telemetry 配置接入。
"""
from __future__ import annotations

import hashlib
import hmac
import stat
import sys
import json
import os
import re
from collections import OrderedDict
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from typing import Any, Optional
from urllib.parse import quote, urlsplit

_TRUTHY = {"1", "true", "yes", "on"}
_FALSY = {"0", "false", "no", "off"}
_LOG_PREFIX = "[agent-insight-observability]"


def _log(level: str, msg: str) -> None:
    try:
        from jiuwenswarm.common.utils import logger

        getattr(logger, level)("%s %s", _LOG_PREFIX, msg)
    except Exception:
        print(f"{_LOG_PREFIX} {msg}")


def _bool_env(name: str) -> Optional[bool]:
    raw = os.environ.get(name)
    if raw is None:
        return None
    val = raw.strip().lower()
    if val in _TRUTHY:
        return True
    if val in _FALSY:
        return False
    return None


def _read_telemetry_config() -> dict:
    try:
        from jiuwenswarm.common.config import get_config

        cfg = get_config() or {}
    except Exception as exc:  # 配置不可读时静默退化，绝不拖垮宿主启动
        _log("warning", f"read config failed, falling back to env only: {exc}")
        return {}
    tel = cfg.get("telemetry")
    return tel if isinstance(tel, dict) else {}


def _format_headers(headers: dict) -> str:
    """OTLP 规范的 *_HEADERS 格式：逗号分隔的 key=value。"""
    parts = []
    for key, value in headers.items():
        if key and value is not None and str(value) != "":
            parts.append(f"{key}={value}")
    return ",".join(parts)

def _private_record(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_size > 16384:
        raise ValueError("Invalid Trace route file")
    return json.loads(path.read_text(encoding="utf-8"))


def _route_state():
    return Path(__file__).resolve().parent.parent.parent / "insight-harbor-rail"


def _session_capture(session):
    state = _route_state()
    path = state / "sessions" / ("trace-" + hashlib.sha256(session.encode()).hexdigest())
    try:
        marker = _private_record(path)
    except FileNotFoundError:
        return None  # No experiment binding: retain the existing collector.
    route = marker["route"]
    if not re.fullmatch(r"[a-f0-9]{64}", route):
        raise ValueError("Invalid Trace route")
    try:
        target = _private_record(state / f"trace-target-{route}.json")
    except FileNotFoundError:
        raise ValueError("Missing Trace destination") from None
    key = hmac.new(target["token"].encode(), ("jiuwen-trace-v1\n" + target["project"]).encode(), hashlib.sha256).hexdigest()
    proof = hmac.new(key.encode(), session.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(hashlib.sha256(key.encode()).hexdigest(), route) or not hmac.compare_digest(proof, marker["proof"]):
        raise ValueError("Trace route does not match session")
    return target


def _read_capture(session=None) -> Optional[dict]:
    try:
        capture = _session_capture(session) if session else None
        if capture is None:
            capture = json.loads(Path(__file__).with_name("capture.json").read_text(encoding="utf-8"))
        endpoint, token = capture["endpoint"], capture["token"]
        if not isinstance(endpoint, str) or not isinstance(token, str):
            raise ValueError("Invalid capture settings")
        address = urlsplit(endpoint)
        _ = address.port  # Reject malformed ports before creating an exporter.
        if (
            address.scheme not in ("http", "https") or not address.hostname or address.username is not None
            or address.password is not None or address.query or address.fragment
            or not re.fullmatch(r"/v1/projects/[A-Za-z0-9_-]+/observation/otlp/v1/traces", address.path)
            or not re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token)
        ):
            raise ValueError("Invalid capture settings")
        return capture
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        _log("warning", "Invalid Agent Insight capture settings. Rerun the installer.")
        return {}


def _resolve_settings() -> Optional[dict]:
    tel = _read_telemetry_config()
    capture = _read_capture()
    if capture is not None:
        if not capture or _bool_env("OTEL_ENABLED") is False:
            return None
        try:
            sample_rate = float(tel.get("sample_rate", 1.0))
        except (TypeError, ValueError):
            sample_rate = 1.0
        return {
            "exporter": "otlp_http",
            "endpoint": capture["endpoint"],
            "service_name": "jiuwenswarm",
            "sample_rate": sample_rate,
            "headers": {"Authorization": quote("Bearer " + capture["token"], safe="")},
            "managed": True,
        }
    traces = tel.get("traces") if isinstance(tel.get("traces"), dict) else {}

    # ---- enabled：env OTEL_ENABLED 优先（与 config.yaml 注释一致） ----
    enabled = _bool_env("OTEL_ENABLED")
    if enabled is None:
        enabled = bool(tel.get("enabled", False))

    exporter_kind = str(traces.get("exporter") or tel.get("exporter") or "otlp").strip().lower()
    if exporter_kind in ("none", ""):
        enabled = False
    if not enabled:
        return None

    endpoint = (
        os.environ.get("AGENT_INSIGHT_OTLP_ENDPOINT")
        or os.environ.get("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
        or traces.get("endpoint")
        or tel.get("endpoint")
    )
    # agent-insight 的 OTLP 摄入端点是 OTLP/HTTP（protobuf）→ 默认 http。
    # **不读 config.yaml telemetry.protocol**：它的默认值是 grpc（通用 OTEL 默认，
    # 指向 localhost:4317），对我们的 http 端点是陷阱。只认显式 env 覆盖。
    protocol = str(os.environ.get("AGENT_INSIGHT_OTLP_PROTOCOL") or "http").strip().lower()
    service_name = str(tel.get("service_name") or "jiuwenswarm").strip() or "jiuwenswarm"

    try:
        sample_rate = float(tel.get("sample_rate", 1.0))
    except (TypeError, ValueError):
        sample_rate = 1.0

    # ---- headers：telemetry.headers + traces.headers + api-key env，逐层覆盖 ----
    headers: dict = {}
    if isinstance(tel.get("headers"), dict):
        headers.update(tel["headers"])
    if isinstance(traces.get("headers"), dict):
        headers.update(traces["headers"])
    api_key = os.environ.get("AGENT_INSIGHT_API_KEY")
    if api_key:
        headers["x-witty-api-key"] = api_key

    # exporter kind → agent-core ObservabilityConfig.exporter（otlp_http / otlp_grpc / console）
    if exporter_kind == "console":
        ac_exporter = "console"
    elif protocol == "grpc":
        ac_exporter = "otlp_grpc"
    else:
        ac_exporter = "otlp_http"

    if ac_exporter != "console" and not endpoint:
        _log("warning", "telemetry enabled but no endpoint configured; skipping")
        return None

    return {
        "exporter": ac_exporter,
        "endpoint": endpoint,
        "service_name": service_name,
        "sample_rate": sample_rate,
        "headers": headers,
    }


def _apply_header_env(headers: dict) -> None:
    """把鉴权 header 通过 OTEL 标准环境变量交给底层 exporter。

    agent-core 不直传通用 headers，但空 headers 时 exporter 会回退读这些 env。
    显式 set（让我们的 x-witty-api-key 生效），仅当用户未自行指定时不覆盖。
    """
    if not headers:
        return
    header_str = _format_headers(headers)
    if not header_str:
        return
    os.environ.setdefault("OTEL_EXPORTER_OTLP_TRACES_HEADERS", header_str)
    os.environ.setdefault("OTEL_EXPORTER_OTLP_HEADERS", header_str)

@contextmanager
def _exporter_headers(settings: dict):
    if not settings.get("managed"):
        _apply_header_env(settings["headers"])
        yield
        return
    name = "OTEL_EXPORTER_OTLP_TRACES_HEADERS"
    previous = os.environ.get(name)
    os.environ[name] = _format_headers(settings["headers"])
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = previous


class _SessionTraces:
    """Keep the native trace context in Jiuwen. Only regroup spans sent to Agent Insight."""

    def __init__(self, namespace: str):
        self.namespace = namespace
        self.runs = OrderedDict()
        self.lock = Lock()

    def start(self, span):
        a = span.attributes or {}
        session = a.get("gen_ai.conversation.id")
        turn = (a.get("openjiuwen.trace.root")
                and a.get("openjiuwen.trajectory.record.kind") == "turn"
                and a.get("openjiuwen.execution.subject.kind") == "main_agent"
                and isinstance(session, str) and session.strip() and not session.startswith("process_cli_"))
        if turn:
            digest = hashlib.sha256(f"jiuwenswarm:{self.namespace}:{session}".encode()).digest()
            run = (int.from_bytes(digest[:16], "big"), span.context.span_id, session)
        elif not span.parent:
            return span.context.trace_id, None
        # HTTP instrumentation can put unrelated requests and multiple turns in one native trace.
        with self.lock:
            if not turn:
                run = self.runs.get((span.parent.trace_id, span.parent.span_id))
                if not run:
                    return span.context.trace_id, None
            self.runs[(span.context.trace_id, span.context.span_id)] = run
            if len(self.runs) > 65536:
                self.runs.popitem(last=False)
            return run[0], run[2]

    def project(self, spans):
        from opentelemetry.sdk.trace import ReadableSpan
        from opentelemetry.trace import SpanContext

        result = []
        for span in spans:
            original = span.context
            with self.lock:
                run = self.runs.get((original.trace_id, original.span_id))
                if not run and span.parent:
                    run = self.runs.get((span.parent.trace_id, span.parent.span_id))
            if not run:
                result.append(span)
                continue
            trace_id, turn_id, _ = run

            def context(span_id):
                return SpanContext(trace_id, span_id, False, original.trace_flags, original.trace_state)

            attrs = dict(span.attributes)
            attrs["agent_insight.original_trace_id"] = f"{original.trace_id:032x}"
            name = span.name
            parent = context(span.parent.span_id) if span.parent else None
            if original.span_id == turn_id:
                parent = None
                attrs["agent_insight.session_turn"] = True
            result.append(ReadableSpan(name=name, context=context(original.span_id), parent=parent,
                                       attributes=attrs, resource=span.resource, events=span.events,
                                       links=span.links, kind=span.kind, status=span.status,
                                       instrumentation_scope=span.instrumentation_scope,
                                       start_time=span.start_time, end_time=span.end_time))
        return result


class _CaptureRoutes:
    """Pin a complete endpoint/key pair at session start, before the SDK queues spans."""

    def __init__(self):
        self.lock = Lock()
        self.routes = OrderedDict()
        self.current = None

    def bind(self, trace_id, session):
        with self.lock:
            if trace_id in self.routes:
                self.routes.move_to_end(trace_id)
                return
            # The installer replaces the file atomically. Never combine fields
            # from two reads or fall back to an old project on a bad update.
            capture = _read_capture(session)
            target = (capture["endpoint"], capture["token"]) if capture else None
            if target != self.current:
                self.current = target
            self.routes[trace_id] = self.current
            if len(self.routes) > 65536:
                self.routes.popitem(last=False)

    def group(self, spans):
        groups = {}
        with self.lock:
            for span in spans:
                target = self.routes.get(span.context.trace_id)
                if target:
                    groups.setdefault(target, []).append(span)
        return groups


def _session_options(initialize):
    import inspect
    if not {"span_exporter_override", "additional_span_processors"} <= set(inspect.signature(initialize).parameters):
        _log("warning", "Jiuwen SDK 缺少导出扩展接口，保留原生逐轮 Trace，采集配置更新需重启")
        return {}
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.trace import SpanProcessor
    from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExporter, SpanExportResult

    traces = _SessionTraces(str(_route_state().parent))
    routes = _CaptureRoutes()

    class SessionExporter(SpanExporter):
        def __init__(self):
            self.clients = OrderedDict()

        def export(self, spans):
            # Only the batch worker touches HTTP clients. Keep the last two
            # connections for overlapping sessions during a configuration change.
            result = SpanExportResult.SUCCESS
            for target, group in routes.group(traces.project(spans)).items():
                try:
                    if target not in self.clients:
                        endpoint, token = target
                        self.clients[target] = OTLPSpanExporter(
                            endpoint=endpoint, headers={"Authorization": "Bearer " + token})
                        if len(self.clients) > 2:
                            self.clients.popitem(last=False)[1].shutdown()
                    self.clients.move_to_end(target)
                    if self.clients[target].export(group) != SpanExportResult.SUCCESS:
                        result = SpanExportResult.FAILURE
                except Exception:
                    _log("warning", "Jiuwen Trace export failed for one capture destination")
                    result = SpanExportResult.FAILURE
            return result

        def shutdown(self):
            for client in self.clients.values():
                client.shutdown()
            self.clients.clear()

    # Jiuwen calls an override synchronously. Keep network I/O on the SDK batch worker.
    batch = BatchSpanProcessor(SessionExporter())

    class QueueExporter(SpanExporter):
        closed = False

        def export(self, spans):
            if not self.closed:
                for span in spans:
                    batch.on_end(span)
            return SpanExportResult.SUCCESS

        def shutdown(self):
            if not self.closed:
                self.closed = True
                batch.shutdown()

    queue = QueueExporter()

    class RunTracker(SpanProcessor):
        def on_start(self, span, parent_context=None):
            if not queue.closed:
                routes.bind(*traces.start(span))

        def force_flush(self, timeout_millis=30000):
            return queue.closed or batch.force_flush(timeout_millis)

    return {"span_exporter_override": queue, "additional_span_processors": (RunTracker(),)}


# BaseExtension 仅在 jiuwenswarm 进程内可 import；测试/独立运行时允许缺失。
try:
    from jiuwenswarm.extensions.sdk import BaseExtension as _BaseExtension
except Exception:  # pragma: no cover - 仅产品进程外发生
    _BaseExtension = object  # type: ignore[assignment, misc]


class AgentInsightObservabilityExtension(_BaseExtension):
    """把 telemetry 配置接到 agent-core 内建 OTLP exporter（零代码观测接入）。"""

    def __init__(self) -> None:
        self._initialized = False
        self._owns_provider = False
        self._release_agent = None
        self._queue = None
        self._registration = None
        self._released = False

    async def initialize(self, config: Any) -> None:  # noqa: D401 - 契约方法
        # loader 不调用 initialize（只调 register_extensions）；真正接线在 wire() 完成。
        return None

    def wire(self) -> None:
        if self._initialized or self._registration is not None:
            return
        self._released = False
        settings = _resolve_settings()
        if settings is None:
            _log("info", "telemetry 未启用，跳过观测接入")
            return
        try:
            from openjiuwen.agent_teams.observability import (
                ObservabilityConfig,
                init_observability,
                is_initialized,
            )
        except Exception as exc:
            _log("warning", f"import agent-core observability failed: {exc}")
            return

        # Enterprise can import both extensions/ and application_plugins/ under
        # different module names. They share one SDK and one data directory.
        if settings.get("managed"):
            sdk = sys.modules["openjiuwen.agent_teams.observability"]
            collectors = vars(sdk).setdefault("_agent_insight_collectors", {})
            home = _route_state().parent
            entry = collectors.setdefault(home, {"owner": self, "users": 0})
            entry["users"] += 1
            self._registration = collectors, home
            if entry["owner"] is not self:
                return
        try:
            self._owns_provider = not is_initialized()
            config = ObservabilityConfig(
                enabled=True,
                exporter=settings["exporter"],
                endpoint=settings["endpoint"],
                service_name=settings["service_name"],
                sample_rate=settings["sample_rate"],
            )
            options = _session_options(init_observability) if settings.get("managed") else {}
            if options:
                self._queue = options["span_exporter_override"]
                if self._owns_provider:
                    init_observability(config, **options)
                else:
                    # Enterprise can initialize the shared provider before plugins load.
                    from openjiuwen.extensions.observability.setup import init_observability as attach
                    attach(config, **options)
            elif self._owns_provider:
                with _exporter_headers(settings):
                    init_observability(config)
            try:
                import openjiuwen.harness.observability as harness
            except ImportError:
                pass
            else:
                # SDK 的单 Agent 开关不计引用次数，不能在卸载时关闭宿主已启用的采集。
                tracing_enabled = getattr(harness, "is_tracing_enabled", lambda: False)
                if hasattr(harness, "acquire_observability") and not tracing_enabled():
                    harness.acquire_observability(config)
                    self._release_agent = harness.release_observability
        except Exception as exc:
            _log("warning", f"init_observability failed: {exc}")
            # init 先建 provider 再建 exporter 才抛 → 复位，避免 is_initialized() 假阳 +
            # 无 exporter/回调的僵尸状态。
            try:
                from openjiuwen.agent_teams.observability import shutdown_observability

                if self._owns_provider:
                    shutdown_observability()
            except Exception:
                pass
            if self._queue:
                self._queue.shutdown()
            if self._registration:
                collectors.pop(home, None)
                self._registration = None
            return

        self._initialized = True
        if self._queue:
            # The installer can update Python files while an old Worker is still running.
            # Do not allow first use of routed sessions until a compatible exporter has actually loaded.
            try:
                state = _route_state()
                if state.is_dir():
                    (state / "trace-routing-v1.ready").touch(mode=0o600, exist_ok=False)
            except FileExistsError:
                pass
            except OSError:
                _log("warning", "Could not confirm enterprise Trace routing support")
        _log(
            "info",
            f"已接入 agent-insight: exporter={settings['exporter']} "
            f"endpoint={settings['endpoint']} service={settings['service_name']}",
        )

    async def shutdown(self) -> None:
        if self._released:
            return
        self._released = True
        owner = self
        if self._registration:
            collectors, home = self._registration
            self._registration = None
            entry = collectors[home]
            entry["users"] -= 1
            if entry["users"]:
                return
            owner = collectors.pop(home)["owner"]
        await owner._shutdown_collector()

    async def _shutdown_collector(self) -> None:
        if not self._initialized:
            return
        try:
            if self._release_agent is not None:
                self._release_agent()
                self._release_agent = None
            from openjiuwen.agent_teams.observability import shutdown_observability

            if self._owns_provider:
                shutdown_observability()
            self._initialized = False
        except Exception as exc:
            _log("warning", f"shutdown_observability failed: {exc}")
        finally:
            if self._queue:
                self._queue.shutdown()
                self._queue = None


async def register_extensions(registry: Any):
    """jiuwenswarm ExtensionLoader 的入口：加载时完成观测接线。"""
    ext = AgentInsightObservabilityExtension()
    ext.wire()
    return [ext]
