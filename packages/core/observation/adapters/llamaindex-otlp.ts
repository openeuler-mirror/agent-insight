import type { ObservationValue } from '../interfaces/trace-service';

const token = (value: unknown) => {
  const item = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof item === 'number' && Number.isSafeInteger(item) && item >= 0 ? item : undefined;
};
const hasText = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

function reportedUsage(output: ObservationValue | undefined) {
  let input: unknown = output;
  if (typeof output === 'string') {
    if (output.length > 64 * 1024 || !output.trimStart().startsWith('{')) return {};
    try { input = JSON.parse(output); } catch { return {}; }
  }
  const response = record(input);
  const candidates = [response.usage, response.usage_metadata, record(response.raw).usage,
    record(response.additional_kwargs).usage, record(response.additional_kwargs).usage_metadata];
  for (const item of candidates) {
    const usage = record(item);
    const inputTokens = token(usage.prompt_tokens ?? usage.input_tokens);
    const outputTokens = token(usage.completion_tokens ?? usage.output_tokens);
    const totalTokens = token(usage.total_tokens);
    if (inputTokens !== undefined || outputTokens !== undefined || totalTokens !== undefined) {
      return { inputTokens, outputTokens, totalTokens };
    }
  }
  return {};
}

export function normalizeLlamaIndexOtlpSpan(name: string, values: Record<string, ObservationValue>, rawOperation?: ObservationValue) {
  const kind = values['agent.insight.span.kind'];
  if (kind === 'workflow_step' && name.endsWith('.run_agent_step') &&
    hasText(values['agent.instance.id']) && hasText(values['agent.name'])) {
    values['gen_ai.operation.name'] ??= 'invoke_agent';
    values.subagentName ??= values['agent.name'];
  }
  if (kind !== 'llm') return;

  const streamingSetup = /\.a?stream_chat$/.test(name) && !hasText(values['llamaindex.event']) &&
    !hasText(values['gen_ai.request.model']) &&
    (values['output.value'] === '<builtins.async_generator>' || values['output.value'] === '<builtins.generator>');
  if (streamingSetup && rawOperation === undefined && values['gen_ai.operation.name'] === 'chat') {
    delete values['gen_ai.operation.name'];
  }
  const usage = reportedUsage(values['output.value']);
  if (values['gen_ai.usage.input_tokens'] == null && usage.inputTokens !== undefined) {
    values['gen_ai.usage.input_tokens'] = usage.inputTokens;
  }
  if (values['gen_ai.usage.output_tokens'] == null && usage.outputTokens !== undefined) {
    values['gen_ai.usage.output_tokens'] = usage.outputTokens;
  }
  if (values['gen_ai.usage.total_tokens'] == null && usage.totalTokens !== undefined) {
    values['gen_ai.usage.total_tokens'] = usage.totalTokens;
  }
}
