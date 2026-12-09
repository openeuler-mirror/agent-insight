import type { ObservationSpan } from '../interfaces/trace-service';

type LogTimingPolicy = {
  framework: string;
  prompt: string;
  outcomes: readonly string[];
  completedAtEnd?: readonly string[];
  terminal?: string;
  correlation?: string;
  ignoredSources?: readonly string[];
  backgroundRun?: string;
  fallback?: { begin: string; outcomes: readonly string[]; correlation: string };
};

export const logTraceSource = 'otlp-log';
export const logTimingPolicies: readonly LogTimingPolicy[] = [
  { framework: 'codeagent', prompt: 'user_prompt', outcomes: ['api_response', 'api_error', 'tool_response', 'assistant_response'],
    completedAtEnd: ['api_response', 'api_error', 'tool_response'],
    ignoredSources: ['extract_memories', 'auto_dream'], backgroundRun: 'execution.agent_run_id',
    fallback: { begin: 'api_request', outcomes: ['api_response', 'api_error'], correlation: 'inference_id' } },
  { framework: 'claudecode', prompt: 'user_prompt', outcomes: ['api_request', 'api_error', 'tool_result', 'assistant_response', 'subagent_completed'],
    completedAtEnd: ['api_request', 'api_error', 'tool_result', 'subagent_completed'],
    correlation: 'prompt.id', ignoredSources: ['generate_session_title', 'prompt_suggestion', 'prompt_suggestion_generate', 'away_summary', 'agent_summary'] },
  { framework: 'deepseek-harness', prompt: 'user/message', outcomes: ['assistant/message', 'tool/result'],
    completedAtEnd: ['assistant/message'], terminal: 'turn/end' },
];

export function logTimingPolicy(framework: unknown, source: unknown) {
  return source === logTraceSource ? logTimingPolicies.find(policy => policy.framework === framework) : undefined;
}

export function logTraceLatencyMs(spans: readonly ObservationSpan[], root?: ObservationSpan): number | null | undefined {
  const policy = logTimingPolicy(root?.attributes['agent_insight.framework'], root?.attributes['agent_insight.source']);
  if (!policy) return;
  const records = spans.filter(({ attributes }) => attributes['agent_insight.framework'] === policy.framework &&
    attributes['agent_insight.source'] === logTraceSource && typeof attributes['event.name'] === 'string');
  const ignored = (span: ObservationSpan) => policy.ignoredSources?.includes(String(span.attributes.query_source));
  const runId = (span: ObservationSpan) => policy.backgroundRun && span.attributes[policy.backgroundRun];
  const backgroundRuns = new Set(records.flatMap(span => {
    const run = runId(span);
    return ignored(span) && typeof run === 'string' && run ? [run] : [];
  }));
  const foreground = records.filter(span => !ignored(span) && !backgroundRuns.has(String(runId(span) ?? '')));
  const isPrompt = (span: ObservationSpan) => span.attributes['event.name'] === policy.prompt && span.attributes.role === 'user';
  const fallback = foreground.some(isPrompt) ? undefined : policy.fallback;
  const outcomes = fallback?.outcomes ?? policy.outcomes;
  const correlation = fallback?.correlation ?? policy.correlation;
  const points = foreground.flatMap(span => {
    const name = span.attributes['event.name'];
    const begin = fallback ? name === fallback.begin : isPrompt(span);
    const phase = begin ? 1 : name === policy.terminal ? 3 : outcomes.includes(String(name)) ? 2 : 0;
    const key = correlation && span.attributes[correlation];
    const time = typeof name === 'string' && policy.completedAtEnd?.includes(name)
      ? span.endTimeUnixNano ?? span.startTimeUnixNano : span.startTimeUnixNano;
    return phase ? [{ at: BigInt(time), phase, key: typeof key === 'string' ? key : '' }] : [];
  }).sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : a.phase - b.phase || (a.key < b.key ? -1 : Number(a.key > b.key)));
  let begin: typeof points[number] | undefined;
  let lastOutcome: bigint | undefined;
  let total: bigint | undefined;
  for (const point of points) {
    if (point.phase === 1) {
      if (lastOutcome !== undefined && begin) total = (total ?? 0n) + lastOutcome - begin.at;
      begin = point;
      lastOutcome = undefined;
    } else if (begin && (!begin.key || !point.key || point.key === begin.key)) {
      lastOutcome = point.at;
      if (point.phase === 3 || fallback) {
        total = (total ?? 0n) + point.at - begin.at;
        begin = lastOutcome = undefined;
      }
    }
  }
  if (lastOutcome !== undefined && begin) total = (total ?? 0n) + lastOutcome - begin.at;
  return total === undefined ? null : Number(total) / 1_000_000;
}
