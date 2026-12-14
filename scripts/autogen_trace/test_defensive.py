"""Standalone Trace faults never replace business execution or cancellation."""
import asyncio
import logging
from contextlib import aclosing, contextmanager
import threading
import unittest
import importlib.util
from unittest.mock import patch

from autogen_agentchat.agents import AssistantAgent
from autogen_ext.models.replay import ReplayChatCompletionClient
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor

import agent_insight_autogen as sdk
from test_traced_agent import Capture


class PausedStream(ReplayChatCompletionClient):
    closed = False

    async def create_stream(self, messages, **kwargs):
        try:
            yield 'first'
            pending = asyncio.create_task(asyncio.Event().wait())
            kwargs['cancellation_token'].link_future(pending)
            await pending
        finally:
            self.closed = True


class Tests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertIsNone(importlib.util.find_spec('platform_adapter'))
        self.assertIsNone(importlib.util.find_spec('ras_runtime'))
        self.provider = trace.get_tracer_provider()
        self.capture = Capture()
        self.provider.add_span_processor(sdk.AssociationProcessor())
        self.provider.add_span_processor(SimpleSpanProcessor(self.capture))
        self.insight = sdk.AutoGenTrace(self.provider)

    async def asyncTearDown(self):
        self.insight.close()

    async def exercise(self, fault, stream=False):
        model = ReplayChatCompletionClient(['business reply'])
        agent = self.insight.agent(AssistantAgent, 'worker', model_client=model, model_client_stream=stream)
        with fault, self.assertLogs('agent_insight_autogen', level='WARNING'):
            if stream:
                items = [item async for item in self.insight.run_stream(agent, task='work')]
                result = items[-1]
            else:
                result = await self.insight.run(agent, task='work')
        self.assertEqual(result.messages[-1].content, 'business reply')
        await model.close()

    async def test_model_client_keyword_and_shared_wrapper(self):
        model = ReplayChatCompletionClient(['one', 'two'])
        with self.assertRaisesRegex(TypeError, 'keyword'):
            self.insight.agent(AssistantAgent, 'worker', model)
        first = self.insight.agent(AssistantAgent, 'first', model_client=model)
        second = self.insight.agent(AssistantAgent, 'second', model_client=model)
        self.assertIs(sdk._observe_model(model), sdk._observe_model(model))
        await model.close()

    async def test_bad_serialization_preserves_normal_and_streamed_result(self):
        for stream in (False, True):
            await self.exercise(patch.object(sdk, 'encode', side_effect=ValueError('serialization failed')), stream)

    async def test_result_and_event_failures_preserve_delivery(self):
        for stream in (False, True):
            await self.exercise(patch.object(sdk.ObservedModel, '_result', side_effect=RuntimeError('result failed')), stream)
        await self.exercise(patch.object(sdk, '_agent_item', side_effect=RuntimeError('event failed')), True)

    async def test_business_exception_is_not_replaced_by_cleanup_failure(self):
        original = ValueError('original business error')
        @contextmanager
        def broken_cleanup():
            try:
                yield
            finally:
                raise RuntimeError('observation cleanup')
        with self.assertLogs('agent_insight_autogen', level='WARNING'):
            try:
                with sdk._observation_scope(broken_cleanup):
                    raise original
            except ValueError as error:
                self.assertIs(error, original)
            else:
                self.fail('Business exception swallowed')

    async def test_failed_observation_entry_does_not_run_business_twice(self):
        calls = []
        @contextmanager
        def broken_entry():
            raise ValueError('entry failed')
            yield
        with self.assertLogs('agent_insight_autogen', level='WARNING'):
            with sdk._observation_scope(broken_entry):
                calls.append('business')
        self.assertEqual(calls, ['business'])

    async def test_cancellation_still_propagates(self):
        with self.assertRaises(asyncio.CancelledError):
            with sdk._observation():
                raise asyncio.CancelledError()








    async def test_metadata_and_wrapper_faults_preserve_agent(self):
        class BadMetadata(ReplayChatCompletionClient):
            @property
            def dump_component(self):
                raise RuntimeError('metadata unavailable')
        model = BadMetadata(['metadata fallback'])
        with self.assertLogs('agent_insight_autogen', level='WARNING'):
            agent = self.insight.agent(AssistantAgent, 'worker', model_client=model)
        result = await self.insight.run(agent, task='work')
        self.assertEqual(result.messages[-1].content, 'metadata fallback')
        await model.close()
        for target in ('_observe_model', 'ObservedAgent.__init__'):
            model = ReplayChatCompletionClient(['wrapper fallback'])
            with patch('agent_insight_autogen.' + target, side_effect=RuntimeError('wrapper failed')):
                with self.assertLogs('agent_insight_autogen', level='WARNING'):
                    agent = self.insight.agent(AssistantAgent, 'worker', model_client=model)
            result = await self.insight.run(agent, task='work')
            self.assertEqual(result.messages[-1].content, 'wrapper fallback')
            await model.close()

    async def test_business_constructor_is_never_retried_or_swallowed(self):
        calls = []
        original = ValueError('business constructor failed')
        def constructor(*args, **kwargs):
            calls.append(1)
            raise original
        with self.assertRaises(ValueError) as raised:
            self.insight.agent(constructor)
        self.assertIs(raised.exception, original)
        self.assertEqual(calls, [1])




    async def test_early_stream_close_does_not_cancel_callers_shared_token(self):
        from contextlib import aclosing
        from autogen_core import CancellationToken
        from autogen_agentchat.messages import ModelClientStreamingChunkEvent
        from autogen_agentchat.conditions import MaxMessageTermination
        from autogen_agentchat.teams import RoundRobinGroupChat
        parent = CancellationToken()
        for use_team in (False, True):
            model = PausedStream(['unused'])
            agent = self.insight.agent(AssistantAgent, 'worker', model_client=model, model_client_stream=True)
            target = RoundRobinGroupChat([agent], termination_condition=MaxMessageTermination(2)) if use_team else agent
            async with aclosing(self.insight.run_stream(target, task='cancel', cancellation_token=parent)) as stream:
                async for item in stream:
                    if isinstance(item, ModelClientStreamingChunkEvent):
                        break
            self.assertFalse(parent.is_cancelled())
            self.assertTrue(model.closed)
            await model.close()

    async def test_callers_cancel_still_reaches_model(self):
        from contextlib import aclosing
        from autogen_core import CancellationToken
        from autogen_agentchat.messages import ModelClientStreamingChunkEvent
        parent = CancellationToken()
        model = PausedStream(['unused'])
        agent = self.insight.agent(AssistantAgent, 'worker', model_client=model, model_client_stream=True)
        try:
            with self.assertRaises(asyncio.CancelledError):
                async with aclosing(self.insight.run_stream(agent, task='cancel', cancellation_token=parent)) as stream:
                    async for item in stream:
                        if isinstance(item, ModelClientStreamingChunkEvent):
                            parent.cancel()
            self.assertTrue(model.closed)
        finally:
            await model.close()



    async def test_simple_import_and_async_context_keep_trace_and_model_ownership(self):
        from test_traced_agent import CountingReplay
        model = CountingReplay(['context reply'])
        self.assertIs(sdk.AssistantAgent, sdk.create_assistant_agent)
        agent = sdk.AssistantAgent('worker', model_client=model)
        try:
            async with self.insight as active:
                self.assertIs(active, self.insight)
                result = await active.run(agent, task='Context task', task_id='context-success')
                self.assertEqual(result.messages[-1].content, 'context reply')
            self.assertEqual(model.close_calls, 0)
            spans = [span for span in self.capture.spans if span.attributes.get('session.id') == 'context-success']
            self.assertEqual(sum(span.attributes.get('agent.insight.span.kind') == 'llm' for span in spans), 1)
            self.assertEqual(sum(span.attributes.get('agent.insight.span.kind') == 'agent' for span in spans), 1)
            with self.assertRaisesRegex(RuntimeError, 'closed'):
                await self.insight.run(agent, task='closed')
        finally:
            await model.close()

    async def test_async_context_preserves_business_errors_and_cancellation(self):
        for failure in (ValueError('model business failure'), asyncio.CancelledError()):
            class Failing(ReplayChatCompletionClient):
                async def create(self, *args, **kwargs):
                    raise failure
            model = Failing(['unused'])
            insight = sdk.AutoGenTrace(self.provider)
            agent = sdk.AssistantAgent('worker', model_client=model)
            try:
                with self.assertRaises(type(failure)) as caught:
                    async with insight:
                        await insight.run(agent, task='Failure')
                self.assertIs(caught.exception, failure)
                with self.assertRaisesRegex(RuntimeError, 'closed'):
                    await insight.run(agent, task='closed')
            finally:
                await model.close()


    async def test_custom_agent_public_members_are_forwarded(self):
        class Custom(AssistantAgent):
            @property
            def public_label(self):
                return "custom-label"

            def public_method(self):
                return "custom-method"

        model = ReplayChatCompletionClient(['unused'])
        try:
            agent = self.insight.agent(Custom, 'worker', model_client=model)
            self.assertEqual(agent.public_label, 'custom-label')
            self.assertEqual(agent.public_method(), 'custom-method')
            with self.assertRaises(AttributeError):
                getattr(agent, 'missing_member')
            if hasattr(agent.delegate, 'model_context'):
                self.assertIs(agent.model_context, agent.delegate.model_context)
            uninitialized = object.__new__(sdk.ObservedAgent)
            with self.assertRaises(AttributeError):
                getattr(uninitialized, 'delegate')
        finally:
            await model.close()

    async def test_drain_failure_preserves_early_exit_business_error_and_cancellation(self):
        class CleanupFailure(ReplayChatCompletionClient):
            async def create_stream(self, messages, **kwargs):
                yield 'first chunk'
                pending = asyncio.create_task(asyncio.Event().wait())
                kwargs['cancellation_token'].link_future(pending)
                try:
                    await pending
                except asyncio.CancelledError:
                    raise RuntimeError('client failed during cleanup')

        for original in (None, ValueError('caller business failure'), asyncio.CancelledError('caller cancel')):
            with self.subTest(original=type(original).__name__):
                model = CleanupFailure(['unused'])
                agent = self.insight.agent(AssistantAgent, 'worker', model_client=model, model_client_stream=True)
                caught = None
                try:
                    with self.assertLogs('agent_insight_autogen', level='WARNING'):
                        try:
                            async with aclosing(self.insight.run_stream(agent, task='interrupt')) as stream:
                                async for item in stream:
                                    if type(item).__name__ == 'ModelClientStreamingChunkEvent':
                                        if original is not None:
                                            raise original
                                        break
                        except BaseException as error:
                            caught = error
                    self.assertIs(caught, original)
                    self.assertIsNone(sdk._task.get())
                    self.assertIsNone(sdk._agent.get())
                finally:
                    await model.close()

    async def test_drain_warning_failure_does_not_break_early_close(self):
        class BrokenTeam:
            async def run_stream(self, **kwargs):
                yield 'first'
                raise RuntimeError('cleanup failed')

        with patch.object(sdk.logger, 'warning', side_effect=RuntimeError('logging failed')):
            async with aclosing(self.insight.run_stream(BrokenTeam(), task='close')) as stream:
                async for _ in stream:
                    break
        self.assertIsNone(sdk._task.get())



if __name__ == '__main__':
    provider = TracerProvider()
    trace.set_tracer_provider(provider)
    unittest.main()
