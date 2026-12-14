import type { ObservationValue } from '../interfaces/trace-service';

type Attributes = Record<string, ObservationValue>;

export function normalizeAcTrailOtlpAttributes(
  scopeName: unknown, traceId: unknown, resource: Readonly<Attributes>, values: Attributes,
) {
  const kind = values['actrail.action.kind'];
  if (typeof kind !== 'string' || (scopeName !== 'actrail.semantic_actions' && resource['actrail.trace.id'] == null)) return;

  values['agent_insight.framework'] = 'actrail';
  if (typeof traceId === 'string') values['gen_ai.conversation.id'] ??= traceId;
  if (values['actrail.action.status'] === 'failed' || values['actrail.action.status'] === 'error') {
    values['otel.status_code'] ??= 'ERROR';
  }

  function alias(key: string, nativeKey: string) {
    const value = values[nativeKey];
    if ((typeof value === 'string' && value.trim()) || typeof value === 'number' || typeof value === 'boolean') {
      values[key] ??= value;
    }
  }

  switch (kind) {
    case 'llm.request':
      alias('input', 'llm.request.message_preview');
      alias('gen_ai.request.model', 'llm.request.model');
      break;
    case 'llm.call':
      alias('gen_ai.request.model', 'llm.call.model');
      break;
    case 'llm.response':
      // Responses carry usage and may arrive separately from the call span.
      values['gen_ai.operation.name'] ??= 'chat';
      alias('gen_ai.response.model', 'llm.response.model');
      alias('gen_ai.provider.name', 'llm.response.provider_id');
      alias('gen_ai.usage.input_tokens', 'llm.response.prompt_tokens');
      alias('gen_ai.usage.output_tokens', 'llm.response.completion_tokens');
      alias('gen_ai.usage.total_tokens', 'llm.response.total_tokens');
      alias('output', 'llm.response.content_text');
      alias('agent_insight.framework.output', 'llm.response.content_text');
      break;
    case 'llm.tool_call':
      values['gen_ai.operation.name'] ??= 'execute_tool';
      alias('gen_ai.tool.name', 'llm.tool_call.name');
      alias('gen_ai.tool.call.id', 'llm.tool_call.id');
      break;
    case 'llm.tool_result':
      alias('gen_ai.tool.call.id', 'llm.tool_result.id');
      alias('output', 'llm.tool_result.content_json');
      alias('gen_ai.tool.call.result', 'llm.tool_result.content_json');
      break;
  }
}
