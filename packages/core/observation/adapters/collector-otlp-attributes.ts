import type { ObservationValue } from '../interfaces/trace-service';
import { normalizeLlamaIndexOtlpSpan } from './llamaindex-otlp';

type Attributes = Readonly<Record<string, ObservationValue>>;
const frameworkKeys = ['agent_insight.framework', 'agent.framework', 'agent.insight.framework', 'framework', 'gen_ai.framework'];
const operations = new Map([
  ['agent', 'invoke_agent'],
  ['llm', 'chat'],
  ['tool', 'execute_tool'],
  ['mcp', 'execute_tool'],
]);
const nativeServices = new Map([
  ['opencode', 'opencode'], ['openclaw', 'openclaw'], ['openclaw-gateway', 'openclaw'],
  ['jiuwenswarm', 'jiuwen'], ['openjiuwen', 'jiuwen'],
  ['xiaoo', 'xiaoo'], ['llamaindex', 'llamaindex'],
  ['qoder', 'qoder'], ['qoder-cn-cli', 'qoder'], ['qoder-cn-desktop', 'qoder'], ['qoder-jetbrains', 'qoder'],
  ['actrail', 'actrail'], ['qwen-code', 'qwencode'], ['qwencode', 'qwencode'], ['qwenpaw', 'qwenpaw'],
  ['workbuddy', 'workbuddy'], ['hermes', 'hermes'], ['mcts-xgovernor', 'mcts-xgovernor'],
]);
const openClawAliases = {
  'agent.name': ['openclaw.agent'],
  'gen_ai.conversation.id': ['openclaw.session.id', 'openclaw.sessionId'],
  'gen_ai.request.model': ['openclaw.model'],
  'gen_ai.provider.name': ['openclaw.provider'],
  'gen_ai.usage.input_tokens': ['openclaw.tokens.input'],
  'gen_ai.usage.output_tokens': ['openclaw.tokens.output'],
  'gen_ai.usage.total_tokens': ['openclaw.tokens.total'],
  'gen_ai.tool.name': ['openclaw.toolName'],
} as const;

const collectorAliases: Readonly<Record<string, readonly string[]>> = {
  input: ['input.value'],
  output: ['output.value'],
  'gen_ai.request.model': ['llm.model_name'],
  'gen_ai.provider.name': ['llm.provider'],
  'gen_ai.usage.input_tokens': ['llm.token_count.prompt'],
  'gen_ai.usage.output_tokens': ['llm.token_count.completion'],
  'gen_ai.usage.total_tokens': ['llm.token_count.total'],
  'gen_ai.tool.name': ['tool.name'],
  'gen_ai.tool.call.arguments': ['tool.arguments'],
  'gen_ai.tool.call.result': ['tool.result', 'tool.output'],
};

const tokenAliases = {
  input_tokens: ['gen_ai.usage.prompt_tokens', 'gen_ai.response.usage.input_tokens', 'llm.usage.prompt_tokens', 'llm.token_count.prompt', 'input_tokens', 'input_token_count'],
  output_tokens: ['gen_ai.usage.completion_tokens', 'gen_ai.response.usage.output_tokens', 'llm.usage.completion_tokens', 'llm.token_count.completion', 'output_tokens', 'output_token_count'],
  total_tokens: ['gen_ai.response.usage.total_tokens', 'llm.usage.total_tokens', 'llm.token_count.total', 'total_tokens', 'total_token_count'],
  reasoning_tokens: ['llm.token_count.reasoning', 'reasoning_tokens'],
};

export function normalizeTokenUsage(values: Record<string, ObservationValue>) {
  for (const [key, aliases] of Object.entries(tokenAliases)) {
    const canonical = `gen_ai.usage.${key}`;
    const count = [canonical, ...aliases].map(name => values[name]).find(value =>
      (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
      Number.isSafeInteger(Number(value)) && Number(value) >= 0);
    if (count !== undefined) values[canonical] = count;
  }
}

export function declaredOtlpFramework(attributes: Attributes) {
  for (const key of frameworkKeys) {
    const value = attributes[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

function applyAliases(values: Record<string, ObservationValue>, aliases: Readonly<Record<string, readonly string[]>>) {
  for (const [target, keys] of Object.entries(aliases)) {
    if (values[target] != null) continue;
    const value = keys.map(key => values[key]).find(candidate => candidate != null);
    if (value != null) values[target] = value;
  }
}

export function normalizeCollectorOtlpAttributes(name: string, declared: string | undefined, resource: Attributes, reported: Attributes,
  values: Record<string, ObservationValue>) {
  const collector = reported['agent.insight.framework'] ?? resource['agent.insight.framework'];
  const service = values['service.name'];
  const native = typeof service === 'string' ? nativeServices.get(service.toLowerCase()) : undefined;
  const framework = declared ?? native;
  if (!framework || (collector !== framework && native !== framework)) return;
  normalizeCollectorSpanFields(name, framework, resource, reported, values);
}

export function normalizeCollectorSpanFields(name: string, framework: string, resource: Attributes, reported: Attributes,
  values: Record<string, ObservationValue>) {
  values['agent_insight.framework'] = framework;
  const kind = values['agent.insight.kind'] ?? values['agent.insight.span.kind'] ?? values['agent.insight.trace_type'] ??
    values['openinference.span.kind'] ?? values['gen_ai.span.kind'];
  const operation = typeof kind === 'string' ? operations.get(kind.toLowerCase()) : undefined;
  if (operation && values['gen_ai.operation.name'] == null) values['gen_ai.operation.name'] = operation;

  if (framework === 'openclaw') {
    applyAliases(values, openClawAliases);
    if (name === 'openclaw.model.usage') values['agent_insight.model.aggregate'] = true;
    if (name === 'openclaw.model.usage' || name === 'openclaw.model.call') values['gen_ai.operation.name'] ??= 'chat';
    if (name === 'openclaw.tool.execution') values['gen_ai.operation.name'] ??= 'execute_tool';
  }
  applyAliases(values, collectorAliases);
  if (framework === 'xiaoo' && values['gen_ai.operation.name'] === 'invoke_agent') {
    applyAliases(values, { 'agent.name': ['witty.agent.name'] });
  }
  if (framework === 'jiuwen') applyAliases(values, { 'gen_ai.conversation.id': ['agentteam.session.id'] });
  if (framework === 'llamaindex') normalizeLlamaIndexOtlpSpan(name, values, reported['gen_ai.operation.name']);
  const session = values['session.id'] ?? resource['session.id'];
  if (values['gen_ai.conversation.id'] == null && typeof session === 'string') values['gen_ai.conversation.id'] = session;
  const toolStatus = values['tool.status'] ?? values['tool.outcome'] ?? values['openclaw.outcome'];
  if (values['gen_ai.operation.name'] === 'execute_tool' &&
      (toolStatus === 'failed' || toolStatus === 'error' || toolStatus === 'blocked')) values['otel.status_code'] = 'ERROR';
}
