import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';

const traceId = '1'.repeat(32);
const root = '2'.repeat(16);
const step = '3'.repeat(16);
const wrapper = '4'.repeat(16);
const call = '5'.repeat(16);
const withoutUsage = '6'.repeat(16);

test('LlamaIndex separates stream setup from model calls and reads explicit usage and Agent identities', () => {
  const attribute = ([key, value]: [string, string]) => ({ key, value: { stringValue: value } });
  const span = (spanId: string, parentSpanId: string, name: string, attributes: Record<string, string>) =>
    ({ traceId, spanId, parentSpanId, name, startTimeUnixNano: '1000', endTimeUnixNano: '5000',
       attributes: Object.entries(attributes).map(attribute) });
  const fixture = { resourceSpans: [{
    resource: { attributes: [attribute(['service.name', 'llamaindex']), attribute(['agent.insight.framework', 'llamaindex'])] },
    scopeSpans: [{ spans: [
      span(step, root, 'AgentWorkflow.run_agent_step', { 'agent.insight.span.kind': 'workflow_step',
        'agent.name': 'Specialist', 'agent.instance.id': 'trace:workflow:Specialist' }),
      span(wrapper, step, 'OpenAILike.astream_chat', { 'agent.insight.span.kind': 'llm', 'output.value': '<builtins.async_generator>' }),
      span(call, wrapper, 'OpenAILike.astream_chat', { 'agent.insight.span.kind': 'llm', 'llamaindex.event': 'LLMChatEndEvent',
        'gen_ai.request.model': 'actual-test', 'output.value': '{"raw":{"usage":{"prompt_tokens":9,"completion_tokens":6,"total_tokens":15}}}' }),
      span(withoutUsage, step, 'OpenAILike.astream_chat', { 'agent.insight.span.kind': 'llm', 'llamaindex.event': 'LLMChatStartEvent',
        'gen_ai.request.model': 'actual-test', 'output.value': '<builtins.async_generator>' }),
    ] }],
  }] };
  const byId = new Map(parseOtlp(fixture).map(span => [span.spanId, span]));
  assert.equal(byId.get(step)?.attributes['gen_ai.operation.name'], 'invoke_agent');
  assert.equal(byId.get(step)?.attributes.subagentName, 'Specialist');
  assert.equal(byId.get(wrapper)?.attributes['gen_ai.operation.name'], undefined);
  assert.equal(byId.get(call)?.attributes['gen_ai.operation.name'], 'chat');
  assert.equal(byId.get(call)?.attributes['gen_ai.usage.input_tokens'], 9);
  assert.equal(byId.get(call)?.attributes['gen_ai.usage.output_tokens'], 6);
  assert.equal(byId.get(call)?.attributes['gen_ai.usage.total_tokens'], 15);
  assert.equal(byId.get(withoutUsage)?.attributes['gen_ai.operation.name'], 'chat');
  assert.equal(byId.get(withoutUsage)?.attributes['gen_ai.usage.total_tokens'], undefined);
});
