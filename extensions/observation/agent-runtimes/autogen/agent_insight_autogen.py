"""Explicit, public-interface AutoGen tracing integration (Python AgentChat)."""
from contextlib import aclosing, contextmanager
from contextvars import ContextVar
import asyncio
import dataclasses
import json
import logging
import os
from pathlib import Path
import re
import shlex
import threading
from urllib.parse import urlsplit
import uuid
import weakref

from autogen_agentchat.agents import BaseChatAgent, AssistantAgent as _AssistantAgent
from autogen_agentchat.messages import ToolCallRequestEvent, ToolCallExecutionEvent
from opentelemetry import trace
from opentelemetry.sdk.trace import SpanProcessor
from opentelemetry.sdk.trace.export import BatchSpanProcessor

_task = ContextVar("insight_task", default=None)
_agent = ContextVar("insight_agent", default=None)
_agent_owner = ContextVar("insight_agent_owner", default=None)
_model_wrappers = weakref.WeakValueDictionary()
_model_lock = threading.Lock()
_configure_lock = threading.Lock()
_PROJECT_TRACE_PATH = re.compile(r"/v1/projects/[A-Za-z0-9_-]+/observation/otlp/v1/traces/?$")
_LEGACY_TRACE_PATH = "/api/ingest/otel/v1/traces"
_DEFAULT_TRACE_PATH = "/v1/projects/default/observation/otlp/v1/traces"
logger = logging.getLogger(__name__)


def _warn_observation(message="AutoGen observation failed", *args, **kwargs):
    try:
        logger.warning(message, *args, **kwargs)
    except Exception:
        pass


@contextmanager
def _observation():
    try:
        yield
    except Exception:
        _warn_observation("AutoGen observation failed", exc_info=True)


@contextmanager
def _observation_scope(factory, fallback=None):
    manager = None
    value = fallback
    with _observation():
        candidate = factory()
        value = candidate.__enter__()
        manager = candidate
    try:
        yield value
    except BaseException as exc:
        if isinstance(exc, (asyncio.CancelledError, GeneratorExit)):
            with _observation():
                value.set_attribute("error.type", "CancelledError")
            with _observation():
                value.set_status(trace.Status(trace.StatusCode.ERROR, "AutoGen execution cancelled"))
        if manager is not None:
            with _observation():
                manager.__exit__(type(exc), exc, exc.__traceback__)
        raise
    else:
        if manager is not None:
            with _observation():
                manager.__exit__(None, None, None)




def encode(value):
    return json.dumps(value, ensure_ascii=False, default=lambda x: x.model_dump(mode="json") if hasattr(x, "model_dump") else dataclasses.asdict(x) if dataclasses.is_dataclass(x) else str(x))


class AssociationProcessor(SpanProcessor):
    def on_start(self, span, parent_context=None):
        if _task.get():
            with _observation():
                span.set_attribute("session.id", _task.get())
            with _observation():
                span.set_attribute("agent.insight.framework", "autogen")
        if _agent.get():
            with _observation():
                span.set_attribute("autogen.agent.run_id", _agent.get())

    def on_end(self, span):
        pass

    def force_flush(self, timeout_millis=30000):
        return True


class AutoGenBatchSpanProcessor(BatchSpanProcessor):
    def on_end(self, span):
        attrs = span.attributes or {}
        if attrs.get("agent.insight.framework") != "autogen":
            return
        if (attrs.get("agent.insight.span.kind") in ("workflow", "agent", "llm")
                or attrs.get("gen_ai.operation.name") == "execute_tool" or attrs.get("tool_name")):
            super().on_end(span)


@contextmanager
def task_scope(task, task_id=None, name=None):
    name = Path.cwd().name if name is None else name
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Trace name must be a non-empty project or team name")
    name = name.strip()
    task_id = task_id or uuid.uuid4().hex
    token = _task.set(task_id)
    inherited = [(variable, variable.set(value)) for variable, value in (
        (_agent, None), (_agent_owner, None))]
    try:
        with _observation_scope(lambda: trace.get_tracer("agent-insight-autogen").start_as_current_span(name), trace.INVALID_SPAN) as span:
            with _observation():
                span.set_attribute("agent.insight.span.kind", "workflow")
            with _observation():
                span.set_attribute("input.value", encode(task))
            try:
                yield span
            finally:
                with _observation():
                    span.set_attribute("agent.insight.trace.completed", True)
    finally:
        for variable, previous in reversed(inherited):
            variable.reset(previous)
        _task.reset(token)


@contextmanager
def _agent_scope(agent, messages):
    if not _task.get():
        raise RuntimeError("Run traced agents inside insight.run() or task_scope")
    if _agent_owner.get() is agent:
        yield None
        return
    run_id = f"{_task.get()}/agent/{uuid.uuid4().hex}"
    parent_run = _agent.get()
    token = _agent.set(run_id)
    owner_token = _agent_owner.set(agent)
    current = trace.get_current_span()
    attrs = getattr(current, "attributes", {}) or {}
    native = (attrs.get("gen_ai.operation.name") == "invoke_agent"
              and attrs.get("agent.insight.span.kind") != "agent")
    from contextlib import nullcontext
    scope = lambda: nullcontext(current) if native else trace.get_tracer("agent-insight-autogen").start_as_current_span(f"invoke_agent {agent.name}")
    try:
        with _observation_scope(scope, trace.INVALID_SPAN) as span:
            with _observation():
                span.set_attribute("agent.insight.span.kind", "agent")
            with _observation():
                span.set_attribute("autogen.agent.run_id", run_id)
            if parent_run:
                with _observation():
                    span.set_attribute("autogen.agent.parent_run_id", parent_run)
            with _observation():
                span.set_attribute("gen_ai.agent.name", agent.name)
            with _observation():
                span.set_attribute("input.value", encode(messages))
            yield span
    finally:
        _agent_owner.reset(owner_token)
        _agent.reset(token)


def _agent_item(span, item):
    if span is None:
        return
    with _observation():
        if isinstance(item, (ToolCallRequestEvent, ToolCallExecutionEvent)):
            span.add_event("autogen.message", {"data": encode(item)})
        if hasattr(item, "chat_message"):
            with _observation():
                span.set_attribute("output.value", encode(item.chat_message))


async def _observed_stream(agent, messages, stream):
    from autogen_agentchat.base import Response
    response = None
    with _agent_scope(agent, messages) as span:
        async with aclosing(stream):
            async for item in stream:
                with _observation():
                    _agent_item(span, item)
                if isinstance(item, Response):
                    response = item
                    break
                yield item
    # Official on_messages returns immediately on Response, without draining the generator.
    if response is not None:
        yield response


class ObservedAgent(BaseChatAgent):
    def __init__(self, agent):
        while isinstance(agent, ObservedAgent):
            agent = agent.delegate
        super().__init__(agent.name, agent.description)
        self.delegate = agent

    def __getattr__(self, name):
        if name == "delegate":
            raise AttributeError(name)
        return getattr(self.delegate, name)

    @property
    def produced_message_types(self):
        return self.delegate.produced_message_types

    async def on_messages(self, messages, cancellation_token):
        from autogen_agentchat.base import Response
        result = None
        async for item in self.on_messages_stream(messages, cancellation_token):
            if isinstance(item, Response):
                result = item
        return result

    async def on_messages_stream(self, messages, cancellation_token):
        stream = self.delegate.on_messages_stream(messages, cancellation_token)
        async with aclosing(_observed_stream(self.delegate, messages, stream)) as observed:
            async for item in observed:
                yield item

    async def on_reset(self, cancellation_token):
        return await self.delegate.on_reset(cancellation_token)

    def dump_component(self):
        return self.delegate.dump_component()

    async def save_state(self):
        return await self.delegate.save_state()

    async def load_state(self, state):
        return await self.delegate.load_state(state)

    async def on_pause(self, cancellation_token):
        return await self.delegate.on_pause(cancellation_token)

    async def on_resume(self, cancellation_token):
        return await self.delegate.on_resume(cancellation_token)

    async def close(self):
        return await self.delegate.close()


class ObservedModel:
    def __init__(self, client, model):
        self.delegate, self.model = client, model

    def __getattr__(self, name):
        return getattr(self.delegate, name)

    @contextmanager
    def _call(self, messages):
        with _observation_scope(lambda: trace.get_tracer("agent-insight-autogen").start_as_current_span("chat " + self.model), trace.INVALID_SPAN) as span:
            with _observation():
                span.set_attribute("agent.insight.span.kind", "llm")
            with _observation():
                span.set_attribute("gen_ai.request.model", self.model)
            with _observation():
                span.set_attribute("input.value", encode(messages))
            yield span

    def _result(self, span, result):
        with _observation():
            span.set_attribute("output.value", encode(result.content))
        with _observation():
            span.set_attribute("gen_ai.usage.input_tokens", result.usage.prompt_tokens)
        with _observation():
            span.set_attribute("gen_ai.usage.output_tokens", result.usage.completion_tokens)

    async def create(self, messages, **kwargs):
        with self._call(messages) as span:
            result = await self.delegate.create(messages, **kwargs)
            with _observation():
                self._result(span, result)
            return result

    async def create_stream(self, messages, **kwargs):
        with self._call(messages) as span:
            async with aclosing(self.delegate.create_stream(messages, **kwargs)) as stream:
                async for item in stream:
                    with _observation():
                        if hasattr(item, "usage"):
                            self._result(span, item)
                    yield item


def _resolve_endpoint(endpoint, *, platform_base=False):
    url = urlsplit(endpoint)
    path = url.path.rstrip("/")
    if path.endswith(_LEGACY_TRACE_PATH):
        new_path = path.removesuffix(_LEGACY_TRACE_PATH) + _DEFAULT_TRACE_PATH
    elif not path or platform_base and not path.endswith("/v1/traces"):
        new_path = path + _DEFAULT_TRACE_PATH
    else:
        return endpoint
    return url._replace(path=new_path).geturl()


def configure(endpoint, api_key, provider=None):
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    endpoint = _resolve_endpoint(endpoint)
    with _configure_lock:
        current = trace.get_tracer_provider()
        if not isinstance(current, trace.ProxyTracerProvider) and provider is not current:
            raise RuntimeError("Pass the application's existing TracerProvider; replacing a global provider is unsupported")
        provider = provider or TracerProvider(resource=Resource.create({"service.name": "autogen"}))
        if not callable(getattr(provider, "add_span_processor", None)):
            raise TypeError("An OpenTelemetry SDK TracerProvider is required")
        if getattr(provider, "_agent_insight_autogen_closed", False):
            raise RuntimeError("Trace provider was shut down; initialize once per process")
        configured = getattr(provider, "_agent_insight_autogen_config", None)
        if configured is not None:
            if configured != (endpoint, api_key):
                raise ValueError("AutoGen Trace is already configured with different settings")
            return provider
        scoped = _PROJECT_TRACE_PATH.search(urlsplit(endpoint).path)
        headers = {"Authorization": f"Bearer {api_key}"} if scoped else {"x-witty-api-key": api_key}
        exporter = OTLPSpanExporter(endpoint=endpoint, headers=headers)
        provider.add_span_processor(AssociationProcessor())
        provider.add_span_processor(AutoGenBatchSpanProcessor(exporter))
        provider._agent_insight_autogen_config = (endpoint, api_key)
        if current is not provider:
            trace.set_tracer_provider(provider)
        return provider


def _settings(env_file):
    keys = {"AGENT_INSIGHT_URL", "AGENT_INSIGHT_API_KEY", "AGENT_INSIGHT_TRACE_ENDPOINT"}
    values = {}
    path = Path(env_file) if env_file is not None else None
    if path is not None and path.exists():
        for number, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1):
            line = line.strip()
            if line.startswith("export "):
                line = line[7:].lstrip()
            key, separator, value = line.partition("=")
            key = key.strip()
            if not separator or key not in keys:
                continue
            try:
                parts = shlex.split(value, comments=True, posix=True)
                if len(parts) > 1:
                    raise ValueError()
            except ValueError:
                raise ValueError(f"Invalid Trace setting at {path.name}:{number}") from None
            values[key] = parts[0] if parts else ""
    values.update({key: os.environ[key] for key in keys if key in os.environ})
    endpoint = values.get("AGENT_INSIGHT_TRACE_ENDPOINT", "").strip()
    if not endpoint:
        base = values.get("AGENT_INSIGHT_URL", "").strip().rstrip("/")
        if not base:
            raise ValueError("Set AGENT_INSIGHT_URL in .env or the process environment")
        endpoint = _resolve_endpoint(base, platform_base=True)
    parsed = urlsplit(endpoint)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.query or parsed.fragment or parsed.username or parsed.password:
        raise ValueError("Agent Insight Trace requires an HTTP(S) URL without credentials, query or fragment")
    api_key = values.get("AGENT_INSIGHT_API_KEY", "").strip()
    if not api_key:
        raise ValueError("Set AGENT_INSIGHT_API_KEY in .env or the process environment")
    return _resolve_endpoint(endpoint), api_key


def _model_name(client):
    try:
        dump = getattr(client, "dump_component", None)
        if callable(dump):
            model = dump().config.get("model")
            if isinstance(model, str) and model:
                return model
    except Exception:
        _warn_observation("AutoGen model metadata unavailable", exc_info=True)
    return type(client).__name__


def _observe_model(client, model_name=None):
    if isinstance(client, ObservedModel):
        return client
    resolved_name = model_name or _model_name(client)
    with _model_lock:
        existing = _model_wrappers.get(id(client))
        if existing is not None and existing.delegate is client:
            if model_name is not None and model_name != existing.model:
                raise ValueError("Shared model client already has a different Trace model name")
            return existing
        wrapped = ObservedModel(client, resolved_name)
        _model_wrappers[id(client)] = wrapped
        return wrapped


def _create_observed_agent(agent_type, *args, model_name=None, **kwargs):
    prepared = dict(kwargs)
    try:
        client = prepared.get("model_client")
        if client is not None:
            prepared["model_client"] = _observe_model(client, model_name)
    except Exception:
        _warn_observation("AutoGen model observation unavailable; using original client", exc_info=True)
        prepared = kwargs
    # Never retry business construction: constructors may have side effects.
    agent = agent_type(*args, **prepared)
    try:
        return agent if isinstance(agent, ObservedAgent) else ObservedAgent(agent)
    except Exception:
        _warn_observation("AutoGen Agent observation unavailable; using original Agent", exc_info=True)
        return agent


def create_assistant_agent(name: str, model_client, **kwargs) -> BaseChatAgent:
    """Create an observed AssistantAgent; a factory, not a subclassable Agent type."""
    return _create_observed_agent(_AssistantAgent, name, model_client=model_client, **kwargs)


AssistantAgent = create_assistant_agent


class AutoGenTrace:
    """Small application-facing facade; existing low-level interfaces remain usable."""

    def __init__(self, provider, *, owns_provider=False):
        self.provider = provider
        self._owns_provider = owns_provider
        self._closed = False
        self._close_lock = threading.Lock()

    @classmethod
    def from_env(cls, env_file=".env", *, provider=None):
        endpoint, api_key = _settings(env_file)
        current = trace.get_tracer_provider()
        owns_provider = provider is None and isinstance(current, trace.ProxyTracerProvider)
        if provider is None and not owns_provider:
            provider = current
        return cls(configure(endpoint, api_key, provider), owns_provider=owns_provider)

    def _ensure_open(self):
        if self._closed:
            raise RuntimeError("AutoGenTrace is closed")

    def agent(self, agent_type, *args, model_name=None, **kwargs):
        self._ensure_open()
        if isinstance(agent_type, type) and issubclass(agent_type, _AssistantAgent) and len(args) > 1:
            raise TypeError("Pass AssistantAgent model_client as a keyword argument to insight.agent()")
        return _create_observed_agent(agent_type, *args, model_name=model_name, **kwargs)


    def _flush(self):
        try:
            if not self.provider.force_flush(timeout_millis=30000):
                _warn_observation("AutoGen Trace flush timed out")
        except Exception:
            _warn_observation("AutoGen Trace flush failed")

    @staticmethod
    def _output(span, result):
        with _observation():
            messages = getattr(result, "messages", None)
            if messages:
                span.set_attribute("output.value", encode(messages[-1]))

    async def run(self, team, *, task=None, task_id=None, name=None, **kwargs):
        self._ensure_open()
        try:
            with task_scope(task, task_id=task_id, name=name) as span:
                result = await team.run(task=task, **kwargs)
                self._output(span, result)
                return result
        finally:
            await asyncio.to_thread(self._flush)

    async def run_stream(self, team, *, task=None, task_id=None, name=None, **kwargs):
        from autogen_agentchat.base import TaskResult
        from autogen_core import CancellationToken
        self._ensure_open()
        cancellation = CancellationToken()
        parent_cancellation = kwargs.get("cancellation_token")
        if parent_cancellation is not None:
            reference = weakref.ref(cancellation)
            def cancel_run():
                child = reference()
                if child is not None:
                    child.cancel()
            parent_cancellation.add_callback(cancel_run)
        kwargs["cancellation_token"] = cancellation
        result = None
        try:
            with task_scope(task, task_id=task_id, name=name) as span:
                async with aclosing(team.run_stream(task=task, **kwargs)) as stream:
                    completed = False
                    try:
                        async for item in stream:
                            if isinstance(item, TaskResult):
                                self._output(span, item)
                                completed = True
                                result = item
                                break
                            yield item
                    finally:
                        if not completed:
                            cancellation.cancel()
                            # AutoGen's nested generators must unwind in their original context.
                            try:
                                async for _ in stream:
                                    pass
                            except asyncio.CancelledError:
                                pass
                            except Exception:
                                _warn_observation("AutoGen Trace stream cleanup failed", exc_info=True)
            if result is not None:
                yield result
        finally:
            await asyncio.to_thread(self._flush)


    def close(self):
        with self._close_lock:
            first_close = not self._closed
            self._closed = True
        if first_close:
            self._flush()
            if self._owns_provider:
                with _observation():
                    self.provider._agent_insight_autogen_closed = True
                    self.provider.shutdown()
        return True

    async def aclose(self):
        return await asyncio.to_thread(self.close)

    def __enter__(self):
        self._ensure_open()
        return self

    def __exit__(self, *exc):
        self.close()

    async def __aenter__(self):
        self._ensure_open()
        return self

    async def __aexit__(self, *exc):
        await self.aclose()
