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

import getpass
import hashlib
import json
import os
import tempfile
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import Any


_LEGACY_TRACE_PATH = "/api/ingest/otel/v1/traces"
_DEFAULT_TRACE_PATH = "/v1/projects/default/observation/otlp/v1/traces"


def _default_home() -> Path:
    if os.environ.get("AGENT_INSIGHT_DATA_DIR"):
        raise RuntimeError("AGENT_INSIGHT_DATA_DIR is no longer supported; use AGENT_INSIGHT_HOME.")
    root = os.environ.get("AGENT_INSIGHT_HOME") or str(Path.home() / ".agent-insight")
    return Path(os.path.expandvars(root)).expanduser().resolve()


def _default_spool_root() -> Path:
    return _default_home() / "otel_data" / "llamaindex"


def _account_namespace(api_key: str, endpoint: str = "") -> str:
    if not api_key:
        return "unconfigured"
    digest = hashlib.sha256(f"{endpoint}\0{api_key}".encode()).hexdigest()[:16]
    return f"account-{digest}"


def _default_spool_dir(api_key: str = "", endpoint: str = "") -> Path:
    root = _default_spool_root()
    destination = _normalize_endpoint(endpoint)
    if api_key and destination.endswith(_DEFAULT_TRACE_PATH):
        # Keep pending batches for the same host and account when only its route changes.
        previous = destination.removesuffix(_DEFAULT_TRACE_PATH) + _LEGACY_TRACE_PATH
        existing = root / _account_namespace(api_key, previous) / "spool"
        if existing.is_dir():
            return existing
    return root / _account_namespace(api_key, destination) / "spool"


def _default_user() -> str:
    return (
        os.environ.get("AGENT_INSIGHT_USER")
        or os.environ.get("USER")
        or os.environ.get("USERNAME")
        or getpass.getuser()
        or "anonymous"
    )


def _env_bool(name: str, default: bool) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() not in {"0", "false", "no", "off", ""}


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except (TypeError, ValueError):
        return default


def _normalize_endpoint(value: str) -> str:
    endpoint = value.strip().rstrip("/")
    if not endpoint:
        return ""
    if endpoint.endswith(_LEGACY_TRACE_PATH):
        return endpoint.removesuffix(_LEGACY_TRACE_PATH) + _DEFAULT_TRACE_PATH
    if endpoint.endswith("/v1/traces"):
        return endpoint
    return endpoint + _DEFAULT_TRACE_PATH


@dataclass(slots=True)
class CollectorConfig:
    endpoint: str = ""
    api_key: str = ""
    service_name: str = "llamaindex"
    user: str = field(default_factory=_default_user)
    spool_dir: Path = field(default_factory=_default_spool_dir)
    config_path: Path = field(default_factory=lambda: _default_home() / "llamaindex.json")
    enabled: bool = True
    capture_content: bool = True
    max_content_chars: int = 2_000
    queue_size: int = 2048
    max_open_spans: int = 2048
    batch_size: int = 64
    flush_interval_seconds: float = 2.0
    upload_interval_seconds: float = 2.0
    request_timeout_seconds: float = 10.0
    retry_base_seconds: float = 1.0
    retry_max_seconds: float = 60.0
    spool_claim_timeout_seconds: float = 300.0
    spool_max_bytes: int = 512 * 1024 * 1024

    def __post_init__(self) -> None:
        self.endpoint = _normalize_endpoint(self.endpoint)
        if self.spool_dir in {
            _default_spool_dir(),
            _default_home() / "data" / "llamaindex-spool",
        }:
            self.spool_dir = _default_spool_dir(self.api_key, self.endpoint)
        self.spool_dir = Path(self.spool_dir).expanduser()
        self.config_path = Path(self.config_path).expanduser()
        self.max_content_chars = max(0, self.max_content_chars)
        self.queue_size = max(16, self.queue_size)
        self.max_open_spans = max(16, self.max_open_spans)
        self.batch_size = max(1, self.batch_size)
        self.flush_interval_seconds = max(0.05, self.flush_interval_seconds)
        self.upload_interval_seconds = max(0.05, self.upload_interval_seconds)
        self.request_timeout_seconds = max(0.1, self.request_timeout_seconds)
        self.retry_base_seconds = max(0.05, self.retry_base_seconds)
        self.retry_max_seconds = max(self.retry_base_seconds, self.retry_max_seconds)
        self.spool_claim_timeout_seconds = max(1.0, self.spool_claim_timeout_seconds)
        self.spool_max_bytes = max(1024 * 1024, self.spool_max_bytes)

    @classmethod
    def load(cls, **overrides: Any) -> CollectorConfig:
        config_path = Path(
            overrides.get("config_path")
            or os.environ.get("AGENT_INSIGHT_LLAMA_CONFIG")
            or (_default_home() / "llamaindex.json")
        ).expanduser()
        stored: dict[str, Any] = {}
        if config_path.is_file():
            try:
                value = json.loads(config_path.read_text(encoding="utf-8"))
                if isinstance(value, dict):
                    stored = value
            except (OSError, json.JSONDecodeError):
                stored = {}

        environment_spool = os.environ.get("AGENT_INSIGHT_LLAMA_SPOOL_DIR")
        env: dict[str, Any] = {
            "endpoint": os.environ.get("AGENT_INSIGHT_OTLP_ENDPOINT")
            or os.environ.get("AGENT_INSIGHT_HOST"),
            "api_key": os.environ.get("AGENT_INSIGHT_API_KEY"),
            "service_name": os.environ.get("AGENT_INSIGHT_LLAMA_SERVICE_NAME"),
            "user": os.environ.get("AGENT_INSIGHT_USER"),
            "spool_dir": environment_spool,
            "enabled": _env_bool("AGENT_INSIGHT_LLAMA_ENABLED", True)
            if "AGENT_INSIGHT_LLAMA_ENABLED" in os.environ
            else None,
            "capture_content": _env_bool("AGENT_INSIGHT_LLAMA_CAPTURE_CONTENT", True)
            if "AGENT_INSIGHT_LLAMA_CAPTURE_CONTENT" in os.environ
            else None,
            "max_content_chars": _env_int("AGENT_INSIGHT_LLAMA_MAX_CONTENT_CHARS", 2_000)
            if "AGENT_INSIGHT_LLAMA_MAX_CONTENT_CHARS" in os.environ
            else None,
            "queue_size": _env_int("AGENT_INSIGHT_LLAMA_QUEUE_SIZE", 2048)
            if "AGENT_INSIGHT_LLAMA_QUEUE_SIZE" in os.environ
            else None,
            "max_open_spans": _env_int("AGENT_INSIGHT_LLAMA_MAX_OPEN_SPANS", 2048)
            if "AGENT_INSIGHT_LLAMA_MAX_OPEN_SPANS" in os.environ
            else None,
            "batch_size": _env_int("AGENT_INSIGHT_LLAMA_BATCH_SIZE", 64)
            if "AGENT_INSIGHT_LLAMA_BATCH_SIZE" in os.environ
            else None,
            "spool_max_bytes": _env_int(
                "AGENT_INSIGHT_LLAMA_SPOOL_MAX_BYTES", 512 * 1024 * 1024
            )
            if "AGENT_INSIGHT_LLAMA_SPOOL_MAX_BYTES" in os.environ
            else None,
            "spool_claim_timeout_seconds": _env_int(
                "AGENT_INSIGHT_LLAMA_SPOOL_CLAIM_TIMEOUT_SECONDS", 300
            )
            if "AGENT_INSIGHT_LLAMA_SPOOL_CLAIM_TIMEOUT_SECONDS" in os.environ
            else None,
        }
        valid = {item.name for item in fields(cls)}
        values = {key: value for key, value in stored.items() if key in valid}
        values.update({key: value for key, value in env.items() if value is not None})
        values.update({key: value for key, value in overrides.items() if value is not None})
        values["config_path"] = config_path
        explicit_spool = overrides.get("spool_dir") or environment_spool
        if not explicit_spool:
            candidate = Path(values.get("spool_dir") or _default_spool_dir()).expanduser()
            default_root = _default_spool_root().expanduser()
            old_default = (_default_home() / "data" / "llamaindex-spool").expanduser()
            try:
                is_managed = candidate == old_default or candidate.is_relative_to(default_root)
            except (OSError, ValueError):
                is_managed = False
            if is_managed:
                stored_endpoint = _normalize_endpoint(str(stored.get("endpoint") or ""))
                selected_endpoint = _normalize_endpoint(str(values.get("endpoint") or ""))
                stored_key = str(stored.get("api_key") or "")
                selected_key = str(values.get("api_key") or "")
                # Preserve an existing managed directory while its destination
                # is unchanged, including the legacy key-only namespace. A
                # destination/key switch always gets a fresh namespace so old
                # batches can never be uploaded to the new server.
                if not stored or stored_endpoint != selected_endpoint or stored_key != selected_key:
                    values["spool_dir"] = _default_spool_dir(selected_key, selected_endpoint)
        return cls(**values)

    def write(self) -> None:
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        payload = asdict(self)
        payload["spool_dir"] = str(self.spool_dir)
        payload["config_path"] = str(self.config_path)
        descriptor, name = tempfile.mkstemp(prefix=".llamaindex-", dir=self.config_path.parent)
        temporary = Path(name)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=2)
            temporary.replace(self.config_path)
        finally:
            temporary.unlink(missing_ok=True)

    @property
    def ready(self) -> bool:
        return self.enabled and bool(self.endpoint and self.api_key)

    def redacted(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["api_key"] = f"***{self.api_key[-4:]}" if self.api_key else ""
        payload["spool_dir"] = str(self.spool_dir)
        payload["config_path"] = str(self.config_path)
        return payload
