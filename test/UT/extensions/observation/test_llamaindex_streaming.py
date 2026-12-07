import inspect
import json
import os
import tempfile
import unittest
from pathlib import Path

from llama_index.core.base.llms.types import ChatMessage, ChatResponse
from llama_index.core.instrumentation.events.llm import (
    LLMChatEndEvent,
    LLMChatInProgressEvent,
    LLMChatStartEvent,
)

from agent_insight_llamaindex.config import CollectorConfig
from agent_insight_llamaindex.event_handler import LlamaIndexEventHandler
from agent_insight_llamaindex.span_handler import LlamaIndexSpanHandler
from agent_insight_llamaindex.otlp import encode_batch


class LlamaIndexStreamingTest(unittest.IsolatedAsyncioTestCase):
    async def test_waits_for_terminal_response_and_exports_provider_tokens(self):
        await self._exercise_stream(usage_in_progress=False)

    async def test_retains_usage_reported_before_the_final_response(self):
        await self._exercise_stream(usage_in_progress=True)

    async def _exercise_stream(self, usage_in_progress):
        emitted = []
        def capture(span):
            emitted.append(span)
            return True

        with tempfile.TemporaryDirectory() as directory:
            config = CollectorConfig(spool_dir=Path(directory))
            span_handler = LlamaIndexSpanHandler(config, emit=capture)
            handler = LlamaIndexEventHandler(span_handler=span_handler)
            args = inspect.signature(lambda: None).bind()
            span_id = "OpenAILike.astream_chat-53e869e1-dff1-43bc-bcbb-43f731136af0"
            messages = [ChatMessage(role="user", content="Read order.txt")]
            response = ChatResponse(
                message=ChatMessage(role="assistant", content="The order shipped"),
                raw={"usage": {"prompt_tokens": 9, "completion_tokens": 6, "total_tokens": 15}},
            )

            async def responses():
                yield response

            try:
                span_handler.span_enter(span_id, args)
                handler.handle(LLMChatStartEvent(
                    span_id=span_id, messages=messages, model_dict={"model": "test"}, additional_kwargs={},
                ))
                stream = responses()
                span_handler.span_exit(span_id, args, result=stream)
                self.assertEqual(emitted, [])

                async for final in stream:
                    if usage_in_progress:
                        handler.handle(
                            LLMChatInProgressEvent(span_id=span_id, messages=messages, response=final),
                        )
                        final = ChatResponse(message=final.message)
                    handler.handle(LLMChatEndEvent(span_id=span_id, messages=messages, response=final))
                self.assertEqual(len(emitted), 1)
                attrs = emitted[0].attributes
                self.assertEqual(attrs["gen_ai.usage.input_tokens"], 9)
                self.assertEqual(attrs["gen_ai.usage.output_tokens"], 6)
                self.assertEqual(attrs["gen_ai.usage.total_tokens"], 15)
                self.assertNotIn(span_id, span_handler.open_spans)
                if fixture := os.environ.get("COLLECTOR_TEST_OTLP_OUTPUT"):
                    Path(fixture).write_text(json.dumps([encode_batch(emitted, config)]))
            finally:
                span_handler.close()


if __name__ == "__main__":
    unittest.main()
