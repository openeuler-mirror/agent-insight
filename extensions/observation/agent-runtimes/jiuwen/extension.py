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
仅在构建原生导出器期间注入对应的 Authorization header。
手动部署中缺少此文件时，仍可按宿主原有 telemetry 配置接入。
"""
from __future__ import annotations

import hashlib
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

def _read_capture() -> Optional[dict]:
    try:
        capture = json.loads(Path(__file__).with_name("capture.json").read_text(encoding="utf-8"))
        endpoint, token = capture["endpoint"], capture["token"]
        if not isinstance(endpoint, str) or not isinstance(token, str):
            raise ValueError("Invalid capture settings")
        address = urlsplit(endpoint)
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
    except (OSError, ValueError, KeyError, TypeError):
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
            run = (int.from_bytes(digest[:16], "big"), span.context.span_id)
        elif not span.parent:
            return
        # HTTP instrumentation can put unrelated requests and multiple turns in one native trace.
        with self.lock:
            if not turn:
                run = self.runs.get((span.parent.trace_id, span.parent.span_id))
                if not run:
                    return
            self.runs[(span.context.trace_id, span.context.span_id)] = run
            if len(self.runs) > 65536:
                self.runs.popitem(last=False)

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
            trace_id, turn_id = run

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


def _session_options(config, initialize):
    import inspect
    if not {"span_exporter_override", "additional_span_processors"} <= set(inspect.signature(initialize).parameters):
        _log("warning", "Jiuwen SDK 缺少导出扩展接口，保留原生逐轮 Trace")
        return {}
    try:
        from openjiuwen.extensions.observability.runtime import build_span_exporter
    except ImportError:
        _log("warning", "Jiuwen SDK 缺少原生导出器构造接口，保留原生逐轮 Trace")
        return {}
    from opentelemetry.sdk.trace import SpanProcessor
    from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExporter, SpanExportResult

    traces = _SessionTraces(str(Path(__file__).resolve().parent))
    native = build_span_exporter(config)

    class SessionExporter(SpanExporter):
        def export(self, spans):
            return native.export(traces.project(spans))

        def shutdown(self):
            native.shutdown()

    # Jiuwen calls an override synchronously. Keep network I/O on the SDK batch worker.
    batch = BatchSpanProcessor(SessionExporter())

    class QueueExporter(SpanExporter):
        def export(self, spans):
            for span in spans:
                batch.on_end(span)
            return SpanExportResult.SUCCESS

        def shutdown(self):
            batch.shutdown()

    class RunTracker(SpanProcessor):
        def on_start(self, span, parent_context=None):
            traces.start(span)

        def force_flush(self, timeout_millis=30000):
            return batch.force_flush(timeout_millis)

    return {"span_exporter_override": QueueExporter(), "additional_span_processors": (RunTracker(),)}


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

    async def initialize(self, config: Any) -> None:  # noqa: D401 - 契约方法
        # loader 不调用 initialize（只调 register_extensions）；真正接线在 wire() 完成。
        return None

    def wire(self) -> None:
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

        self._owns_provider = not is_initialized()
        try:
            config = ObservabilityConfig(
                enabled=True,
                exporter=settings["exporter"],
                endpoint=settings["endpoint"],
                service_name=settings["service_name"],
                sample_rate=settings["sample_rate"],
            )
            with _exporter_headers(settings):
                if self._owns_provider:
                    options = _session_options(config, init_observability) if settings.get("managed") else {}
                    init_observability(config, **options)
                else:
                    _log("info", "observability 已初始化，复用已有 provider")
                try:
                    from openjiuwen.harness.observability import (
                        acquire_observability,
                        release_observability,
                    )
                except ImportError:
                    pass
                else:
                    # 新版 SDK 只有 acquire 后才允许宿主创建单 Agent 的 root span。
                    acquire_observability(config)
                    self._release_agent = release_observability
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
            return

        self._initialized = True
        _log(
            "info",
            f"已接入 agent-insight: exporter={settings['exporter']} "
            f"endpoint={settings['endpoint']} service={settings['service_name']}",
        )

    async def shutdown(self) -> None:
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


async def register_extensions(registry: Any):
    """jiuwenswarm ExtensionLoader 的入口：加载时完成观测接线。"""
    ext = AgentInsightObservabilityExtension()
    ext.wire()
    return [ext]
