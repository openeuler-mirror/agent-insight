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

from __future__ import annotations

import inspect
import re
from collections.abc import Callable
from typing import Any

from llama_index.observability.otel.base import OTelCompatibleSpanHandler
from llama_index_instrumentation.span import SimpleSpan
from opentelemetry import context as otel_context
from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.trace import set_span_in_context
from pydantic import Field

from .config import CollectorConfig
from .context import trace_metadata
from .exporter import AgentInsightSpanExporter
from .model import SpanRecord
from .serialization import add_content_attribute, add_json_attribute, extract_nodes


STREAM_PROGRESS_EVENTS = {"LLMChatInProgressEvent", "LLMCompletionInProgressEvent"}


class CollectorSpan(SimpleSpan):
    trace_id: str
    otel_span_id: str
    otel_parent_span_id: str | None = None
    session_id: str
    name: str
    kind: str = "span"
    attributes: dict[str, Any] = Field(default_factory=dict)


def _span_name(identifier: str) -> str:
    uuid_suffix = re.search(
        r"-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        identifier,
        re.IGNORECASE,
    )
    if uuid_suffix:
        return identifier[: uuid_suffix.start()]
    head, separator, tail = identifier.rpartition("-")
    return head if separator and len(tail) >= 8 else identifier


def _method(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower()


def _workflow_context_identity(context: Any) -> int:
    face = getattr(context, "_face", context)
    adapter = getattr(face, "_internal_adapter", None)
    run_state = getattr(adapter, "_queues", adapter)
    return id(run_state if run_state is not None else face)


def _tool_result_value(tool_output: Any) -> Any:
    """Return the runtime value without LlamaIndex's ToolOutput envelope.

    OpenCode and Hermes expose a tool's actual result as the trace output.  A
    LlamaIndex ``ToolOutput`` additionally contains duplicated metadata such as
    ``tool_name``, ``raw_input``, ``blocks`` and ``is_error``.  Keep those in
    their dedicated trace fields and surface only the value returned by the
    tool so Skill output remains readable (for example, the loaded SKILL.md).
    """

    missing = object()
    raw_output = getattr(tool_output, "raw_output", missing)
    if raw_output is not missing and raw_output is not None:
        return raw_output

    content = getattr(tool_output, "content", missing)
    if content is not missing and content is not None:
        return content

    blocks = getattr(tool_output, "blocks", None)
    if isinstance(blocks, (list, tuple)):
        texts = [
            text
            for block in blocks
            if isinstance((text := getattr(block, "text", None)), str) and text
        ]
        if texts:
            return "\n".join(texts)

    return tool_output


def _kind(name: str, instance: Any, arguments: dict[str, Any]) -> str:
    method = _method(name)
    class_name = type(instance).__name__.lower() if instance is not None else name.lower()
    event = arguments.get("ev") or arguments.get("event")
    event_name = type(event).__name__.lower() if event is not None else ""
    if method in {"chat", "achat", "stream_chat", "astream_chat", "complete", "acomplete"}:
        return "llm"
    if method == "call_tool" or event_name == "toolcall":
        return "tool"
    # A @step method may have a domain-oriented name such as
    # ``retrieve_documents`` or ``call_tool_with_retry``.  The Workflow event
    # argument is the authoritative signal; classify it before method-name
    # heuristics so every decorated step remains visible as a Workflow Step.
    if event_name and event_name != "toolcall":
        return "workflow_step"
    if "retriev" in method or "retriever" in class_name:
        return "retriever"
    if method in {"synthesize", "asynthesize", "get_response", "aget_response"}:
        return "synthesizer"
    if method == "run" and "agent" in class_name:
        return "agent"
    if method == "run" and "workflow" in class_name:
        return "workflow"
    if event_name or method in {
        "init_run",
        "setup_agent",
        "run_agent_step",
        "parse_agent_output",
        "aggregate_tool_results",
    }:
        return "workflow_step"
    if method in {"query", "aquery"}:
        return "chain"
    return "span"


class LlamaIndexSpanHandler(OTelCompatibleSpanHandler):
    config: CollectorConfig = Field(default=None)  # type: ignore[assignment]
    identities: dict[str, tuple[str, str, str]] = Field(default_factory=dict)
    dropped_open_spans: int = 0
    streaming_spans: set[str] = Field(default_factory=set)

    def __init__(
        self,
        config: CollectorConfig,
        tracer: trace.Tracer | None = None,
        tracer_provider: TracerProvider | None = None,
        emit: Callable[[SpanRecord], bool] | None = None,
        debug: bool = False,
        **kwargs: Any,
    ) -> None:
        provider = tracer_provider
        if tracer is None:
            provider = provider or TracerProvider(resource=Resource.create())
            if emit is not None:
                provider.add_span_processor(
                    SimpleSpanProcessor(AgentInsightSpanExporter(emit))
                )
            tracer = provider.get_tracer("agent-insight-llamaindex.tests")
        super().__init__(
            tracer=tracer,
            tracer_provider=provider,
            debug=debug,
            **kwargs,
        )
        self.config = config

    def close(self) -> None:
        empty = inspect.signature(lambda: None).bind()
        for span_id in list(self.open_spans):
            self.span_drop(
                span_id,
                empty,
                err=RuntimeError("collector shutdown"),
            )
        self.streaming_spans.clear()
        self.identities.clear()
        self.current_span_ids.clear()
        self._events_by_span.clear()
        super().close()

    def _get_parent_context(self, parent_span_id: str | None) -> otel_context.Context:
        if parent_span_id is not None and parent_span_id in self.all_spans:
            return set_span_in_context(self.all_spans[parent_span_id])
        current = trace.get_current_span()
        if parent_span_id is None and current in self.all_spans.values():
            return otel_context.Context()
        return super()._get_parent_context(parent_span_id)

    def new_span(
        self,
        id_: str,
        bound_args: inspect.BoundArguments,
        instance: Any = None,
        parent_span_id: str | None = None,
        tags: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> CollectorSpan:
        self._bound_open_spans()
        name = _span_name(id_)
        simple_span = super().new_span(
            id_, bound_args, instance, parent_span_id, tags, **kwargs
        )
        otel_span = self.all_spans[id_]
        otel_span.update_name(name)
        otel_span_context = otel_span.get_span_context()
        parent = self.identities.get(parent_span_id or "")
        metadata = trace_metadata.get() or {}
        trace_id = f"{otel_span_context.trace_id:032x}"
        otel_span_id = f"{otel_span_context.span_id:016x}"
        otel_parent = parent[1] if parent else None
        session_id = str(metadata.get("session_id") or (parent[2] if parent else trace_id))
        span = CollectorSpan(
            id_=simple_span.id_,
            parent_id=simple_span.parent_id,
            tags=simple_span.tags,
            start_time=simple_span.start_time,
            trace_id=trace_id,
            otel_span_id=otel_span_id,
            otel_parent_span_id=otel_parent,
            session_id=session_id,
            name=name,
            kind=_kind(name, instance, bound_args.arguments),
        )
        self.identities[id_] = (trace_id, otel_span_id, session_id)
        self._capture_input(span, bound_args.arguments, instance)
        self._apply_attributes(span)
        return span

    def _bound_open_spans(self) -> None:
        if len(self.open_spans) < self.config.max_open_spans:
            return
        with self.lock:
            if len(self.open_spans) < self.config.max_open_spans:
                return
            oldest_id = min(
                self.open_spans,
                key=lambda item: self.open_spans[item].start_time,
            )
        empty = inspect.signature(lambda: None).bind()
        self.span_drop(
            oldest_id,
            empty,
            err=RuntimeError("maximum open span limit exceeded"),
        )
        self.dropped_open_spans += 1

    def _apply_attributes(self, span: CollectorSpan) -> None:
        span.attributes.update(
            {
                "agent.insight.framework": "llamaindex",
                "agent.insight.span.kind": span.kind,
                "session.id": span.session_id,
            }
        )
        otel_span = self.all_spans.get(span.id_)
        if otel_span is None:
            return
        for key, value in span.attributes.items():
            if value is not None:
                otel_span.set_attribute(key, value)

    def _capture_input(
        self, span: CollectorSpan, arguments: dict[str, Any], instance: Any
    ) -> None:
        metadata = trace_metadata.get() or {}
        if metadata.get("query"):
            add_content_attribute(span.attributes, "agent.query", metadata["query"], self.config)
        if metadata.get("agent_name"):
            span.attributes["agent.name"] = metadata["agent_name"]
        span.attributes["code.namespace"] = type(instance).__module__ if instance else ""
        span.attributes["code.function"] = _method(span.name)
        event = arguments.get("ev") or arguments.get("event") or arguments.get("start_event")
        current_agent = getattr(event, "current_agent_name", None)
        if current_agent:
            span.attributes["agent.name"] = current_agent
            context = arguments.get("ctx")
            context_identity = (
                _workflow_context_identity(context)
                if context is not None
                else span.otel_span_id
            )
            span.attributes["agent.instance.id"] = (
                f"{span.trace_id}:{context_identity}:{current_agent}"
            )
        user_msg = getattr(event, "user_msg", None)
        if user_msg is None and event is not None and hasattr(event, "get"):
            try:
                user_msg = event.get("user_msg")
            except Exception:
                pass
        if user_msg:
            add_content_attribute(span.attributes, "input.value", user_msg, self.config)
            add_content_attribute(span.attributes, "agent.query", user_msg, self.config)
            if current_agent:
                add_content_attribute(span.attributes, "agent.task", user_msg, self.config)
        elif current_agent:
            task_input = getattr(event, "input", None)
            if task_input:
                add_content_attribute(span.attributes, "agent.task", task_input, self.config)
        if span.kind == "tool" and event is not None:
            span.attributes["tool.name"] = getattr(event, "tool_name", None) or "tool"
            add_content_attribute(
                span.attributes,
                "tool.arguments",
                getattr(event, "tool_kwargs", arguments),
                self.config,
            )
        elif span.kind == "workflow_step":
            span.attributes["workflow.step.name"] = _method(span.name)
            if event is not None:
                span.attributes["workflow.step.input_event"] = type(event).__name__
                add_content_attribute(span.attributes, "input.value", event, self.config)
        elif span.kind in {"retriever", "synthesizer", "chain"}:
            candidate = next(
                (value for key, value in arguments.items() if key not in {"self", "ctx"}), None
            )
            if candidate is not None:
                add_content_attribute(span.attributes, "input.value", candidate, self.config)

    def enrich(self, span_id: str | None, event: Any) -> None:
        if not span_id:
            return
        with self.lock:
            span = self.open_spans.get(span_id)
            if span is None:
                return
            class_name = (
                event.class_name() if hasattr(event, "class_name") else type(event).__name__
            )
            if class_name in STREAM_PROGRESS_EVENTS:
                response = getattr(event, "response", None)
                raw = getattr(response, "raw", None)
                usage = raw.get("usage") if isinstance(raw, dict) else getattr(raw, "usage", None)
                if usage is not None:
                    reported = usage.model_dump() if hasattr(usage, "model_dump") else usage
                    self._set_usage(span, {"usage": reported})
                return
            span.attributes["llamaindex.event"] = class_name
            if class_name.startswith("LLM"):
                span.kind = "llm"
                model, provider = self._model_from_event(event)
                if model:
                    span.attributes["gen_ai.request.model"] = model
                if provider:
                    span.attributes["gen_ai.provider.name"] = provider
                prompt = getattr(event, "prompt", None) or getattr(event, "messages", None)
                if prompt is not None:
                    add_content_attribute(span.attributes, "input.value", prompt, self.config)
                response = getattr(event, "response", None)
                if response is not None:
                    add_content_attribute(span.attributes, "output.value", response, self.config)
                    self._set_usage(span, response)
            elif class_name == "RetrievalStartEvent":
                span.kind = "retriever"
                add_content_attribute(
                    span.attributes,
                    "retrieval.query",
                    getattr(event, "str_or_query_bundle", ""),
                    self.config,
                )
            elif class_name == "RetrievalEndEvent":
                span.kind = "retriever"
                node_values = list(getattr(event, "nodes", []) or [])
                nodes = extract_nodes(node_values, self.config)
                span.attributes["retrieval.document_count"] = len(node_values)
                add_json_attribute(
                    span.attributes,
                    "retrieval.nodes",
                    nodes,
                    self.config,
                )
            elif class_name.startswith("Synthesize"):
                span.kind = "synthesizer"
                query = getattr(event, "query", None)
                response = getattr(event, "response", None)
                if query is not None:
                    add_content_attribute(span.attributes, "input.value", query, self.config)
                if response is not None:
                    add_content_attribute(span.attributes, "output.value", response, self.config)
            elif class_name.startswith("Agent"):
                if span.kind == "span":
                    span.kind = "agent"
                for key in ("input", "user_msg", "arguments"):
                    value = getattr(event, key, None)
                    if value is not None:
                        add_content_attribute(span.attributes, "input.value", value, self.config)
                        break
            self._apply_attributes(span)

    @staticmethod
    def _model_from_event(event: Any) -> tuple[str | None, str | None]:
        value = getattr(event, "model_dict", None)
        if not isinstance(value, dict):
            return None, None
        model = value.get("model") or value.get("model_name")
        provider = value.get("provider") or value.get("class_name")
        return str(model) if model else None, str(provider) if provider else None

    @staticmethod
    def _set_usage(span: CollectorSpan, response: Any) -> None:
        from .serialization import extract_usage

        usage = extract_usage(response)
        if usage["total_tokens"] > 0:
            span.attributes["gen_ai.usage.input_tokens"] = usage["input_tokens"]
            span.attributes["gen_ai.usage.output_tokens"] = usage["output_tokens"]
            span.attributes["gen_ai.usage.total_tokens"] = usage["total_tokens"]

    def finish_stream(self, span_id: str, event: Any) -> None:
        event_name = event.class_name()
        if event_name not in {"LLMChatEndEvent", "LLMCompletionEndEvent", "ExceptionEvent"}:
            return
        with self.lock:
            if span_id not in self.streaming_spans:
                return
            self.streaming_spans.remove(span_id)
        bound = inspect.Signature().bind()
        if event_name == "ExceptionEvent":
            self.span_drop(span_id, bound, err=event.exception)
        else:
            self.span_exit(span_id, bound, result=event.response)

    def _defer_stream_close(self, id_: str, span: CollectorSpan, result: Any) -> bool:
        if span.attributes.get("llamaindex.event") not in {"LLMChatStartEvent", "LLMCompletionStartEvent"}:
            return False
        if not (inspect.isasyncgen(result) or inspect.isgenerator(result)):
            return False
        with self.lock:
            self.streaming_spans.add(id_)
        # The producer coroutine must leave its context before the consumer starts iterating.
        token = self._context_tokens.pop(id_, None)
        previous = self._previous_contexts.pop(id_, None)
        if token is not None:
            try:
                token.var.reset(token)
            except ValueError:
                if previous is not None and trace.get_current_span() is self.all_spans.get(id_):
                    otel_context.attach(previous)
        return True

    def prepare_to_exit_span(
        self,
        id_: str,
        bound_args: inspect.BoundArguments,
        instance: Any = None,
        result: Any = None,
        **kwargs: Any,
    ) -> CollectorSpan | None:
        span = self.open_spans.get(id_)
        if span is None:
            return None
        assert isinstance(span, CollectorSpan)
        if self._defer_stream_close(id_, span, result):
            return None
        self._capture_result(span, result)
        self._apply_attributes(span)
        completed = super().prepare_to_exit_span(
            id_, bound_args, instance, result, **kwargs
        )
        self.identities.pop(id_, None)
        self.completed_spans.clear()
        return completed

    def prepare_to_drop_span(
        self,
        id_: str,
        bound_args: inspect.BoundArguments,
        instance: Any = None,
        err: BaseException | None = None,
        **kwargs: Any,
    ) -> CollectorSpan | None:
        span = self.open_spans.get(id_)
        if span is None:
            return None
        assert isinstance(span, CollectorSpan)
        self.streaming_spans.discard(id_)
        if err is not None:
            span.attributes["error.type"] = type(err).__name__
            add_content_attribute(span.attributes, "error.message", str(err), self.config)
        self._apply_attributes(span)
        dropped = super().prepare_to_drop_span(
            id_, bound_args, instance, err, **kwargs
        )
        self.identities.pop(id_, None)
        self.dropped_spans.clear()
        return dropped

    def _capture_result(self, span: CollectorSpan, result: Any) -> None:
        if result is None:
            return
        if span.kind == "tool":
            tool_output = getattr(result, "tool_output", result)
            span.attributes["tool.status"] = (
                "error" if getattr(tool_output, "is_error", False) else "success"
            )
            add_content_attribute(
                span.attributes,
                "tool.output",
                _tool_result_value(tool_output),
                self.config,
            )
        else:
            add_content_attribute(span.attributes, "output.value", result, self.config)
        if span.kind == "retriever":
            nodes = getattr(result, "nodes", result if isinstance(result, list) else None)
            if nodes is not None:
                node_values = list(nodes)
                extracted = extract_nodes(node_values, self.config)
                span.attributes["retrieval.document_count"] = len(node_values)
                add_json_attribute(
                    span.attributes,
                    "retrieval.nodes",
                    extracted,
                    self.config,
                )
