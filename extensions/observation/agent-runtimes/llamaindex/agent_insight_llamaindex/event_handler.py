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

from typing import Any

from llama_index.observability.otel.base import OTelCompatibleEventHandler
from llama_index_instrumentation.base import BaseEvent
from llama_index_instrumentation.span import active_span_id

from .span_handler import LlamaIndexSpanHandler, STREAM_PROGRESS_EVENTS


class LlamaIndexEventHandler(OTelCompatibleEventHandler):
    span_handler: LlamaIndexSpanHandler

    def handle(self, event: BaseEvent, **kwargs: Any) -> None:
        span_id = event.span_id or active_span_id.get()
        self.span_handler.enrich(span_id, event)
        if event.class_name() not in STREAM_PROGRESS_EVENTS:
            super().handle(event, **kwargs)
        if span_id is not None:
            self.span_handler.finish_stream(span_id, event)
