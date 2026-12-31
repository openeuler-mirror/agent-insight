import { normalizeTokenUsage } from './collector-otlp-attributes';
import { createHash } from 'node:crypto';
import { isAgentOperation, isJiuwenInternalAgentSpan, isFailedJiuwenSkillLoad, isJiuwenSpan, isJiuwenSkillLoader, jiuwenFrameworkKeys, jiuwenFrameworks, type ObservationSpan, type ObservationValue } from '../interfaces/trace-service';

const subjectId = 'openjiuwen.execution.subject.id';
const subjectKind = 'openjiuwen.execution.subject.kind';
const subjectParent = 'openjiuwen.execution.subject.parent_id';
const subjectSession = 'openjiuwen.execution.subject.session_id';
const recordKind = 'openjiuwen.trajectory.record.kind';
const subjectDisplayName = 'openjiuwen.execution.subject.display_name';
const runtimeAgent = 'gen_ai.agent.id';
const agentName = 'gen_ai.agent.name';
const operation = 'gen_ai.operation.name';
const toolName = 'gen_ai.tool.name';
export const jiuwenToolResult = 'gen_ai.tool.call.result';
const framework = 'agent_insight.framework';
export { isJiuwenSpan, isJiuwenSkillLoader, isJiuwenInternalAgentSpan };
const teamRoles = new Set(['team_leader', 'team_member', 'subagent']);
const trajectoryOperations: Readonly<Record<string, string>> = {
  agent: 'invoke_agent', inference: 'chat', tool: 'execute_tool',
};
const processSessionPrefix = 'process_cli_';
const processAgentStep = '^agent[.].+([.]invoke|[.]task_iteration[.][0-9]+)$';
const processAgentStepName = new RegExp(processAgentStep);
export const jiuwenDelegatedTools = ['task', 'task_tool', 'spawn_teammate', 'spawn_agent', 'subagent_spawn', 'delegate_task'];
export const jiuwenDispatchTargetPaths = [[], ['data'], ['result'], ['output']].flatMap(prefix =>
  ['subagent_id', 'subagentId', 'agent_id', 'agentId', 'session_id', 'sessionId', 'subagent_session_id', 'subagentSessionId']
    .map(key => [...prefix, key]));

export const jiuwenStructureAttributes = [subjectId, subjectKind, subjectParent, subjectSession, recordKind,
  runtimeAgent, agentName, operation, toolName, framework, 'agent.framework', 'agent.insight.framework', 'service.name',
  'gen_ai.conversation.id', 'kind', 'agent.name', 'traceUser', 'otel.status_code'] as const;

type SpanFields = ObservationSpan['attributes'];
type Subject = { id: string; role: string; span: ObservationSpan; source?: ObservationSpan };
type SpanChange = { parentSpanId: string | undefined; attributes?: Record<string, ObservationValue> };

function text(fields: SpanFields, key: string) {
  const value = fields[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

const httpSpanName = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE) +(?:\/|https?:\/\/)/i;
// FastAPI's request spans can lack HTTP attributes even when the enclosing request is instrumented.
const fastApiSpanName = /^fastapi[.]/i;
const fastApiBusinessKinds = ['tool', 'llm', 'skill', 'task', 'execute_tool', 'execute_skill', 'invoke_agent', 'execute_agent'];
const messageRoles = ['user', 'human', 'assistant', 'system'];
const messageFields = ['content', 'input', 'input.value', 'output', 'output.value', 'query'];
const agentSpanName = /^(?:agent[.]|team[.]|tool[.]|llm[.]|chat\b|execute_tool\b)/i;
const transportMarkers = ['openjiuwen.span.forced_close', 'openjiuwen.span.forced_close.reason'];

function isJiuwenHttpTelemetry(span: ObservationSpan) {
  if (!isJiuwenSpan(span)) return false;
  if (span.attributes.kind === 'agent' || typeof span.attributes.executionId === 'string') return false;
  // A business step may arrive in a different OTLP batch from its Agent.
  const fastApi = fastApiSpanName.test(span.name);
  if (fastApi && (fastApiBusinessKinds.includes(text(span.attributes, 'kind') ?? '') ||
    (messageRoles.includes(text(span.attributes, 'role') ?? '') && messageFields.some(key => text(span.attributes, key))))) return false;
  const keys = Object.keys(span.attributes);
  const hasAgentEvidence = agentSpanName.test(span.name) || keys.some(key => key.startsWith('gen_ai.') ||
    key.startsWith('agentteam.') || (key.startsWith('openjiuwen.') && !transportMarkers.includes(key)) ||
    key === 'agent_insight.original_trace_id');
  return !hasAgentEvidence && (httpSpanName.test(span.name) || fastApi ||
    keys.some(key => key.startsWith('http.')) ||
    text(span.attributes, 'asgi.event.type')?.startsWith('http.') === true);
}

export function withoutJiuwenHttpTraces(spans: ObservationSpan[]) {
  let transport = false;
  const evidence = new Set<string>();
  for (const span of spans) {
    if (isJiuwenHttpTelemetry(span)) transport = true;
    else evidence.add(span.traceId);
  }
  return transport ? spans.filter(span => evidence.has(span.traceId)) : spans;
}

function nativeMainTurn(span: ObservationSpan) {
  const a = span.attributes;
  return a['openjiuwen.trace.root'] === true && a[recordKind] === 'turn' && a[subjectKind] === 'main_agent'
    && a['agent_insight.session_turn'] !== true && !!text(a, 'gen_ai.conversation.id') && isJiuwenSpan(span);
}

const primaryRoles = ['main_agent', 'team_leader'];

export function provisionalJiuwenChild(span: ObservationSpan) {
  return !!span.parentSpanId && span.attributes['openjiuwen.trace.root'] !== true && isJiuwenSpan(span) &&
    (['team_member', 'subagent'].includes(roleOf(span)) || !!text(span.attributes, subjectParent));
}

// The native turn often finishes last and has no name. Only an unambiguous
// top-level subject may supply it, regardless of iteration or receipt order.
function primaryName(root: ObservationSpan, spans: readonly ObservationSpan[], indexedName?: string | null) {
  if (!isJiuwenSpan(root) || text(root.attributes, subjectParent) ||
      ['subagentName', 'agentName', 'agent.name', agentName].some(key => text(root.attributes, key))) return;
  // A page can omit the named invocation or a conflicting report.
  if (indexedName !== undefined) return indexedName === root.attributes['service.name'] ? undefined : indexedName;
  const expected = roleOf(root) || (root.attributes['openjiuwen.agent.mode'] === 'team' ? 'team_leader' : '');
  let role: string | undefined;
  let id = text(root.attributes, subjectId)?.trim();
  let name: string | undefined;
  for (const span of spans) {
    const fields = span.attributes;
    const candidate = roleOf(span);
    if ((expected && candidate !== expected) || !primaryRoles.includes(candidate) || text(fields, subjectParent) || !isJiuwenSpan(span)) continue;
    const key = text(fields, subjectId)?.trim();
    if (!key) continue;
    const label = text(fields, agentName)?.trim();
    if ((role && role !== candidate) || (id && id !== key) || (name && label && name !== label)) return;
    role = candidate;
    id = key;
    name ??= label;
  }
  return name === root.attributes['service.name'] ? undefined : name;
}

export function projectJiuwenRoot(spans: ObservationSpan[], indexedRoot?: string, indexedName?: string | null) {
  const turn = indexedRoot ? undefined : spans.filter(nativeMainTurn).sort(compareSpans)[0];
  const id = indexedRoot ?? turn?.spanId;
  const root = turn ?? (id ? spans.find(span => span.spanId === id) : spans.filter(span => !span.parentSpanId).sort(compareSpans)[0]);
  const label = root && primaryName(root, spans, indexedName);
  const relocate = indexedRoot || turn?.parentSpanId;
  if (!label && !relocate) return spans;
  return spans.map(span => {
    if (label && span === root) span = { ...span, attributes: { ...span.attributes, 'agent.name': label } };
    // Native exporters can wrap a turn in an HTTP server span.
    if (!relocate) return span;
    if (span.spanId === id && span.parentSpanId && nativeMainTurn(span)) {
      return { ...span, parentSpanId: undefined, attributes: { ...span.attributes, kind: 'agent', [operation]: 'invoke_agent' } };
    }
    if (span.spanId !== id && !span.parentSpanId && isJiuwenHttpTelemetry(span)) return { ...span, parentSpanId: id };
    return span;
  });
}

export function jiuwenFrameworkSql(fields: string) {
  const frameworks = jiuwenFrameworkKeys.map(key => `lowerUTF8(JSONExtractString(${fields}, '${key}'))`).join(',');
  return `hasAny([${frameworks}], [${jiuwenFrameworks.map(value => `'${value}'`).join(',')}])`;
}

export function jiuwenPrimaryReportsSql() {
  const field = (key: string) => `trimBoth(JSONExtractString(s.6,'${key}'))`;
  const role = `JSONExtractString(s.6,'${subjectKind}')`;
  const expected = `coalesce(nullIf(JSONExtractString(root_span.6,'${subjectKind}'),''),
    if(JSONExtractString(root_span.6,'openjiuwen.agent.mode')='team','team_leader',''))`;
  return `arrayDistinct(arrayMap(s -> tuple(${role},${field(subjectId)},${field(agentName)}),
    arrayFilter(s -> ${role} IN ('${primaryRoles.join("','")}') AND (${expected}='' OR ${expected}=${role}) AND notEmpty(${field(subjectId)})
      AND empty(${field(subjectParent)}) AND ${jiuwenFrameworkSql('s.6')},
      if(${jiuwenFrameworkSql('root_span.6')} AND empty(trimBoth(JSONExtractString(root_span.6,'${subjectParent}'))),trace_spans,[]))))`;
}

export function jiuwenPrimaryNameSql(explicit: string, service: string) {
  const id = `trimBoth(JSONExtractString(attributes,'${subjectId}'))`;
  const provisional = `NOT is_subagent AND notEmpty(current_span.2) AND NOT JSONExtractBool(attributes,'openjiuwen.trace.root')
    AND (JSONExtractString(attributes,'${subjectKind}') IN ('team_member','subagent')
      OR notEmpty(trimBoth(JSONExtractString(attributes,'${subjectParent}')))) AND ${jiuwenFrameworkSql('attributes')}`;
  const inferred = `if(NOT is_subagent AND length(jiuwen_names)=1
    AND arrayUniq(arrayMap(r -> tuple(r.1,r.2),jiuwen_reports))=1
    AND (${id}='' OR ${id}=jiuwen_reports[1].2), jiuwen_names[1], NULL)`;
  return `if(${provisional},${service},coalesce(${explicit},${inferred},${service}))`;
}

export function jiuwenSkillLoaderSql(fields: string) {
  return `(JSONExtractString(${fields},'kind') = 'skill' AND JSONExtractString(${fields},'gen_ai.tool.name') = 'skill_tool'
    AND ${jiuwenFrameworkSql(fields)})`;
}

export function jiuwenHttpSpanSql(fields: string, name: string) {
  const pattern = (re: RegExp) => `match(${name}, '(?i)${re.source.replaceAll('\\', '\\\\')}')`;
  return `(JSONExtractString(${fields},'agent_insight.source')='otlp' AND ${jiuwenFrameworkSql(fields)}
    AND if(${pattern(fastApiSpanName)},
      JSONExtractString(${fields},'kind') NOT IN ('${fastApiBusinessKinds.join("','")}')
      AND NOT (JSONExtractString(${fields},'role') IN ('${messageRoles.join("','")}')
        AND arrayExists(k -> JSONType(${fields},k)='String' AND match(JSONExtractString(${fields},k),'[^[:space:]\\\\p{Z}\\\\x{FEFF}]'),
          ['${messageFields.join("','")}'])),
      ${pattern(httpSpanName)}
      OR arrayExists(k -> startsWith(k,'http.'), JSONExtractKeys(${fields}))
      OR startsWith(JSONExtractString(${fields},'asgi.event.type'),'http.'))
    AND NOT ${pattern(agentSpanName)}
    AND JSONExtractString(${fields},'kind') != 'agent' AND JSONType(${fields},'executionId') != 'String'
    AND NOT arrayExists(k -> startsWith(k,'gen_ai.') OR startsWith(k,'agentteam.') OR k='agent_insight.original_trace_id'
      OR (startsWith(k,'openjiuwen.') AND k NOT IN ('${transportMarkers.join("','")}')), JSONExtractKeys(${fields})))`;
}

export function jiuwenNativeMainTurnSql(fields: string) {
  return `(JSONExtractBool(${fields},'openjiuwen.trace.root')
    AND JSONExtractString(${fields},'${recordKind}')='turn' AND JSONExtractString(${fields},'${subjectKind}')='main_agent'
    AND NOT JSONExtractBool(${fields},'agent_insight.session_turn')
    AND notEmpty(trimBoth(JSONExtractString(${fields},'gen_ai.conversation.id'))) AND ${jiuwenFrameworkSql(fields)})`;
}

function isJiuwenProcessMain(fields: SpanFields) {
  return fields[subjectKind] === 'main_agent' && text(fields, subjectSession)?.startsWith(processSessionPrefix);
}

export function jiuwenProcessAgentStepSql(fields: string, name: string, parent: string) {
  return `(notEmpty(${parent}) AND JSONExtractString(${fields}, '${subjectKind}')='main_agent'
    AND startsWith(JSONExtractString(${fields}, '${subjectSession}'), '${processSessionPrefix}')
    AND JSONExtractString(${fields}, '${recordKind}')='agent' AND match(${name}, '${processAgentStep}')
    AND ${jiuwenFrameworkSql(fields)})`;
}

export function presentJiuwenProcessRoot(span: ObservationSpan): ObservationSpan {
  const fields = span.attributes;
  if (span.parentSpanId || fields[recordKind] !== 'turn' || !isJiuwenSpan(span) || !isJiuwenProcessMain(fields)) return span;
  const label = text(fields, agentName) ?? text(fields, 'agent.name') ?? text(fields, subjectDisplayName) ?? 'main_agent';
  return { ...span, attributes: { ...fields, 'agent.name': label } };
}

export const jiuwenUserMessagePrefixes = ['你收到一条消息：', 'You receive a new message:'] as const;

function userInput(raw: string | undefined) {
  const prefix = jiuwenUserMessagePrefixes.find(value => raw?.startsWith(value));
  if (!raw || !prefix) return raw;
  try {
    const message: unknown = JSON.parse(raw.slice(prefix.length));
    if (message && typeof message === 'object' && 'type' in message && message.type === 'user input' &&
        'content' in message && typeof message.content === 'string') return message.content;
  } catch { /* A nonstandard envelope is retained as reported. */ }
  return raw;
}

export function normalizeJiuwenRoot(span: ObservationSpan, resource: SpanFields = {}): ObservationSpan {
  const fields = span.attributes;
  const role = fields[subjectKind];
  if (!isJiuwenSpan(span) || (span.parentSpanId && fields['openjiuwen.trace.root'] !== true) ||
      (role !== 'main_agent' && role !== 'team_leader')) return span;
  // A directory ID is an observation label only. Delivery still verifies the full request and session.
  const dispatched = role === 'main_agent' && fields[recordKind] === 'turn'
    ? /^(jiuwen-ee-[0-9a-f]{32})_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      .exec(text(fields, 'openjiuwen.request.id') ?? '')?.[1] : undefined;
  const enterpriseId = [text(fields, runtimeAgent), text(resource, runtimeAgent), dispatched]
    .find(id => id && /^jiuwen-ee-[0-9a-f]{32}$/.test(id));
  const name = text(fields, agentName) ?? text(fields, 'agentteam.agent.name') ?? text(resource, agentName);
  const input = fields.input == null ? userInput(text(fields, 'openjiuwen.span.input')) : undefined;
  const output = fields.output == null ? text(fields, 'openjiuwen.span.output') : undefined;
  if (!enterpriseId && !name && input === undefined && output === undefined) return span;
  return { ...span, attributes: { ...fields,
    ...(enterpriseId && { [runtimeAgent]: enterpriseId, agentName: enterpriseId, 'agent.name': enterpriseId }),
    ...(name && { [agentName]: name }), ...(input !== undefined && { input }), ...(output !== undefined && { output }) } };
}

// Tokenize quoted strings before converting Python literals. A quoted field name
// or event in model text must never become a member of the completion envelope.
function parseTeamMessageRepr(text: string): unknown {
  const tokens = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|<TeamRole\.LEADER: 'leader'>|[a-zA-Z_]\w*=?|[{}\[\]]|[\s,:\d.+-]+/gy;
  const values: Record<string, string> = { True: 'true', False: 'false', None: 'null', "<TeamRole.LEADER: 'leader'>": '"leader"' };
  const parts: string[] = [];
  let fields = 0;
  let depth = 0;
  while (tokens.lastIndex < text.length) {
    const match = tokens.exec(text);
    if (!match) return undefined;
    const token = match[0];
    if (token.endsWith('=')) {
      if (depth !== 0) return undefined;
      parts.push(fields++ ? ',' : '', JSON.stringify(token.slice(0, -1)), ':');
    } else if (token.startsWith("'")) {
      parts.push('"', token.slice(1, -1).replace(/\\.|"/g, escape => {
        if (escape === "\\'") return "'";
        return escape === '"' ? '\\"' : escape;
      }), '"');
    } else {
      if (token === '{' || token === '[') depth++;
      if (token === '}' || token === ']') depth--;
      parts.push(Object.hasOwn(values, token) ? values[token] : token);
    }
  }
  if (!fields) return undefined;
  try { return JSON.parse('{' + parts.join('') + '}'); } catch { return undefined; }
}

function isLeaderCompletion(value: unknown, leader: unknown): boolean {
  if (typeof leader !== 'string' || !leader) return false;
  let frame = value;
  if (typeof value === 'string') {
    try { frame = JSON.parse(value); } catch { frame = parseTeamMessageRepr(value); }
  }
  if (!frame || typeof frame !== 'object') return false;
  const message = frame as Record<string, unknown>;
  const payload = message.payload;
  return message.type === 'message' && message.role === 'leader' && message.source_member === leader
    && !!payload && typeof payload === 'object' && 'event_type' in payload && payload.event_type === 'team.completed';
}

export function jiuwenTeamCompletion(spans: readonly ObservationSpan[], root: ObservationSpan | undefined) {
  const teams = spans.filter(span => span.endTimeUnixNano && span.attributes['agent_insight.jiuwen_team_completed'] === true);
  if (!teams.length) return;
  const byId = new Map(spans.map(span => [span.spanId, span]));
  // A batch may contain the team before its request, or a completed nested team.
  return teams.filter(team => {
    if (team.attributes['openjiuwen.trace.root'] === true) return true;
    const seen = new Set([team.spanId]);
    let parent = team.parentSpanId && byId.get(team.parentSpanId);
    while (parent) {
      if (seen.has(parent.spanId) || parent.name.startsWith('team.') || parent.attributes['openjiuwen.trace.root'] === true) return false;
      if (!parent.parentSpanId) return parent === root;
      seen.add(parent.spanId);
      parent = byId.get(parent.parentSpanId);
    }
    return false;
  }).sort((a, b) => Number(BigInt(b.endTimeUnixNano!) - BigInt(a.endTimeUnixNano!)))[0];
}

function toolJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function snapshotValue(raw: unknown, parsed: unknown) {
  // Preserve wire text when canonical JSON would round an ID or recurse too deeply.
  function safe(value: unknown, depth: number): boolean {
    if (typeof value === 'number') return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
    if (!value || typeof value !== 'object') return true;
    return depth < 32 && Object.values(value).every(item => safe(item, depth + 1));
  }
  return typeof raw === 'string' && !safe(parsed, 0) ? raw : parsed ?? raw;
}

function objectFields(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function jiuwenSkillInput(span: ObservationSpan) {
  const fields = span.attributes;
  if (fields[toolName] !== 'skill_tool' || !isJiuwenSpan(span) ||
      (fields[recordKind] != null && fields[recordKind] !== 'tool') ||
      (fields[operation] != null && fields[operation] !== 'execute_tool' && fields[operation] !== 'execute_skill')) return;
  const raw = fields['gen_ai.tool.call.arguments'] ?? fields['gen_ai.tool.input'] ?? fields.input;
  const args = toolJson(raw);
  // Older Jiuwen exporters serialize [positional arguments, keyword arguments].
  const input = Array.isArray(args) && Array.isArray(args[0]) ? args[0][0] : args;
  const name = args === undefined && typeof raw === 'string'
    ? /^\s*(?:\[\s*\[\s*)?\{\s*["']skill_name["']\s*:\s*["']([^"']+)["']/.exec(raw)?.[1] : objectFields(input)?.skill_name;
  if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,127}$/u.test(name.trim())) return;
  return { name: name.trim(), input: snapshotValue(raw, args) };
}

export function jiuwenSkillForSnapshot(span: ObservationSpan) {
  const fields = span.attributes;
  if (!isJiuwenSkillLoader(span) || fields['agent_insight.skill.binding_unverified'] === true ||
      fields['skill.version'] != null || fields.skillVersion != null || fields['skill.digest'] != null ||
      fields['agent_insight.skill.digest'] != null || fields['agent_insight.skill.content_sha256'] != null) return;
  const name = text(fields, 'skill.name');
  const call = jiuwenSkillInput(span);
  if (!name || call?.name !== name) return;
  const result = jiuwenSkillResult(span, name);
  if (!result || result.identityConflict) return;
  const team = fields['evaluation.team.evidence'] === 'team.history.get';
  const packageDigest = fields['evaluation.team.package_digest'];
  if (team && (fields['tool.status'] !== 'completed' || typeof packageDigest !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(packageDigest))) return;
  return { ...call, ...result, ...(team && { packageDigest, output: JSON.stringify([packageDigest, result.output]) }) };
}

function jiuwenSkillResult(span: ObservationSpan, name: string) {
  const fields = span.attributes;
  const rawResult = fields[jiuwenToolResult] ?? fields['gen_ai.tool.output'] ?? fields.output;
  const result = objectFields(toolJson(rawResult));
  if (rawResult != null && rawResult !== '' && !result) return;
  const data = objectFields(result?.data);
  if (isFailedJiuwenSkillLoad(span, result)) return;
  if (data?.skill_name != null && data.skill_name !== name) return { identityConflict: true };
  const content = data?.skill_content;
  const output = snapshotValue(rawResult, result);
  if (typeof content === 'string' && content.trim() && !data?.truncated && !data?.skill_content_truncated && !result?.truncated) {
    return { content, output };
  }
  return { output };
}

export function normalizeJiuwenSkillLoad(span: ObservationSpan, source: 'input' | 'indexed' = 'input'): ObservationSpan | undefined {
  const fields = span.attributes;
  const skill = jiuwenSkillInput(span)?.name;
  if (!skill || (fields['skill.name'] ?? fields.skillName ?? fields.skill ?? skill) !== skill) return;
  // A detached version number is not evidence that this loader executed that catalog version.
  const version = fields['skill.version'] ?? fields.skillVersion;
  if (version != null && !(fields['skill.name'] ?? fields.skillName ?? fields.skill)) {
    return { ...span, attributes: { ...fields, kind: 'skill', [operation]: fields[operation] ?? 'execute_tool' } };
  }
  const load = { ...span, attributes: { ...fields, kind: 'skill', 'skill.name': skill,
    [operation]: fields[operation] ?? 'execute_tool' } };
  // Indexed calls may already have a verified catalog pin. A reported pin still needs the body check.
  const pinned = fields['skill.digest'] ?? fields['agent_insight.skill.digest'];
  if (version != null) {
    const result = jiuwenSkillResult(load, skill);
    if (result?.identityConflict) {
      return { ...load, attributes: { ...load.attributes, 'agent_insight.skill.binding_unverified': true } };
    }
    const content = result?.content;
    if (content && (source === 'input' || pinned == null)) {
      const hash = createHash('sha256').update(content).digest('hex');
      const recorded = fields['agent_insight.skill.content_sha256'];
      return { ...load, attributes: { ...load.attributes, ...(recorded != null && recorded !== hash
        ? { 'agent_insight.skill.binding_unverified': true } : { 'agent_insight.skill.content_sha256': hash }) } };
    }
  }
  return load;
}

export function normalizeJiuwenTrajectorySpan(reported: ObservationSpan) {
  return normalizeTrajectory(reported, 'indexed');
}

export function normalizeReportedJiuwenSpan(reported: ObservationSpan) {
  return normalizeTrajectory(reported, 'input');
}

function normalizeTrajectory(reported: ObservationSpan, source: 'input' | 'indexed'): ObservationSpan {
  // Accept native roots indexed before their service name was recognized.
  let span = reported.attributes['service.name'] === 'jiuwenswarm-agent' ? normalizeJiuwenRoot(reported) : reported;
  if ('agent_insight.jiuwen_team_completed' in span.attributes) {
    const { 'agent_insight.jiuwen_team_completed': ignored, ...attributes } = span.attributes;
    span = { ...span, attributes };
  }
  const fields = span.attributes;
  if (span.name.startsWith('team.') && span.parentSpanId && span.endTimeUnixNano &&
    fields['openjiuwen.agent.mode'] === 'team' && isLeaderCompletion(fields['openjiuwen.span.output'], fields['agentteam.team.leader'])) {
    return { ...span, attributes: { ...fields, 'agent_insight.jiuwen_team_completed': true,
      ...(fields['error.type'] ? { 'otel.status_code': 'ERROR' } : {}) } };
  }
  if (span.name === 'llm.call' && (isJiuwenSpan(span) || text(fields, 'agentteam.session.id'))) {
    const attributes = { ...fields, [operation]: fields[operation] ?? 'chat' };
    normalizeTokenUsage(attributes);
    return { ...span, attributes };
  }
  const load = normalizeJiuwenSkillLoad(span, source);
  if (load) return load;
  const kind = text(fields, recordKind);
  if (!kind || !isJiuwenSpan(span)) return span;
  const processStep = kind === 'agent' && span.parentSpanId && (
    (isJiuwenProcessMain(fields) && processAgentStepName.test(span.name)) ||
    (fields['deepagent.task.iteration'] != null && isJiuwenInternalAgentSpan(span)));
  if (kind === 'step' || kind === 'reasoning' || kind === 'event' || (kind === 'turn' && span.parentSpanId) || processStep) {
    if (fields.kind === 'chain' && fields[operation] == null) return span;
    const attributes: Record<string, ObservationValue> = { ...fields, kind: 'chain' };
    delete attributes[operation];
    return { ...span, attributes };
  }
  const canonical = Object.hasOwn(trajectoryOperations, kind) ? trajectoryOperations[kind] : undefined;
  return canonical && fields[operation] == null
    ? { ...span, attributes: { ...fields, [operation]: canonical } }
    : span;
}

function isAgent(span: ObservationSpan) {
  if (isJiuwenInternalAgentSpan(span)) return false;
  const fields = span.attributes;
  const kind = text(fields, recordKind);
  return kind ? kind === 'agent' : fields.kind === 'agent' || isAgentOperation(span);
}

function compareSpans(left: ObservationSpan, right: ObservationSpan) {
  const diff = BigInt(left.startTimeUnixNano) - BigInt(right.startTimeUnixNano);
  return diff < 0n ? -1 : diff > 0n ? 1 : left.spanId.localeCompare(right.spanId);
}

function roleOf(span: ObservationSpan) {
  return text(span.attributes, subjectKind) ?? '';
}

function isDispatch(span: ObservationSpan) {
  return span.attributes.kind === 'task' || jiuwenDelegatedTools.includes(text(span.attributes, toolName) ?? '');
}

function dispatchTargets(input: ObservationValue | undefined): string[] {
  let body: unknown = input;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return []; }
  }
  return jiuwenDispatchTargetPaths.flatMap(path => {
    const result = path.reduce<unknown>((value, key) =>
      value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined, body);
    return typeof result === 'string' && result.trim() ? [result] : [];
  });
}

function addAlias(aliases: Map<string, string | null>, value: string | undefined, id: string) {
  if (value) aliases.set(value, !aliases.has(value) || aliases.get(value) === id ? id : null);
}

function syntheticAgent(subject: string, source: ObservationSpan, usedIds: Set<string>, root?: ObservationSpan, label?: string): ObservationSpan {
  const a = source.attributes;
  let spanId: string;
  let suffix = 0;
  do {
    spanId = createHash('sha256').update(JSON.stringify(['jiuwen-agent', source.traceId, subject, suffix++])).digest('hex').slice(0, 16);
  } while (usedIds.has(spanId) || /^0+$/.test(spanId));
  usedIds.add(spanId);
  const name = label ?? text(a, agentName) ?? subject;
  const session = text(a, subjectSession) ?? text(a, 'gen_ai.conversation.id');
  const traceUser = text(a, 'traceUser');
  return {
    traceId: source.traceId, spanId, name: root?.name ?? name, startTimeUnixNano: source.startTimeUnixNano,
    attributes: { [framework]: 'jiuwen', kind: 'agent', 'agent.name': name, [agentName]: name, [subjectId]: subject,
      [subjectKind]: roleOf(source), ...(session && { 'gen_ai.conversation.id': session }), ...(traceUser && { traceUser }) },
  };
}

export function jiuwenSkillProjection(spans: readonly ObservationSpan[], team: ReturnType<typeof projectJiuwenAgents>) {
  const project = team?.apply ?? ((span: ObservationSpan) => span);
  if (!spans.some(isJiuwenSkillLoader) || !spans.some(span => teamRoles.has(roleOf(span)))) return project;
  const byId = new Map(spans.map(span => [span.spanId, span]));
  const executions = new Map<string, string | null>();
  for (const span of spans) {
    if (isAgent(span)) addAlias(executions, text(span.attributes, subjectId)?.trim(), span.spanId);
  }
  // A synthetic member or the first of several matching executions cannot establish Skill ownership.
  return (span: ObservationSpan) => {
    const projected = project(span);
    if (!isJiuwenSkillLoader(span)) return projected;
    let cursor = projected;
    let subject = text(cursor.attributes, subjectId)?.trim();
    const seen = new Set<string>();
    while (cursor.parentSpanId && !isAgent(cursor) && !seen.has(cursor.spanId)) {
      seen.add(cursor.spanId);
      const parent = byId.get(cursor.parentSpanId);
      if (!parent) break;
      cursor = project(parent);
      subject ??= text(cursor.attributes, subjectId)?.trim();
    }
    if (!subject) return projected;
    const owner = executions.get(subject);
    if (!owner) return { ...span, attributes: { ...span.attributes, 'agent_insight.skill.owner_unresolved': true } };
    return cursor.spanId === owner ? projected : { ...projected, parentSpanId: owner };
  };
}

export function projectJiuwenAgents(input: readonly ObservationSpan[], originalRoot?: string,
  projectedTargets?: ReadonlyMap<string, string[]>) {
  const team = input.some(span => roleOf(span) === 'team_leader' && isJiuwenSpan(span));
  if (!team && !input.some(span => roleOf(span) === 'subagent' && isJiuwenSpan(span))) return;
  const ordered = [...input].sort(compareSpans);
  const byId = new Map(input.map(span => [span.spanId, span]));
  const nativeRoot = (originalRoot ? byId.get(originalRoot) : undefined) ?? ordered.find(span => !span.parentSpanId) ?? ordered[0];
  const mainSubjectId = !team && nativeRoot && roleOf(nativeRoot) === 'main_agent' && isJiuwenSpan(nativeRoot)
    ? text(nativeRoot.attributes, subjectId) : undefined;
  if (!team && !mainSubjectId) return;
  const declarations = new Map<string, ObservationSpan[]>();
  const aliases = new Map<string, string | null>();
  const sessions = new Map<string, string | null>();
  for (const span of ordered) {
    const id = text(span.attributes, subjectId);
    const role = roleOf(span);
    const eligible = team ? teamRoles.has(role) : role === 'subagent' || (role === 'main_agent' && id === mainSubjectId);
    if (!id || !eligible || !isJiuwenSpan(span)) continue;
    const group = declarations.get(id) ?? [];
    group.push(span);
    declarations.set(id, group);
    addAlias(aliases, text(span.attributes, runtimeAgent), id);
    addAlias(sessions, text(span.attributes, subjectSession) ?? text(span.attributes, 'gen_ai.conversation.id'), id);
  }
  const leaders = [...declarations].filter(([, spans]) => spans.some(span => roleOf(span) === 'team_leader'));
  if (team && (leaders.length !== 1 || ![...declarations.values()].some(spans => spans.some(span => roleOf(span) === 'team_member')))) return;
  const rootSubjectId = mainSubjectId ?? leaders[0]?.[0];
  if (!rootSubjectId) return;
  const ids = new Set(byId.keys());
  const subjects = new Map<string, Subject>();
  for (const [id, reports] of declarations) {
    const source = id === mainSubjectId ? nativeRoot : reports.find(isAgent);
    if (!team && !source) continue;
    const first = source ?? reports[0];
    const root = id === rootSubjectId ? nativeRoot : undefined;
    const label = root && !root.parentSpanId && !roleOf(root) && isJiuwenSpan(root)
      ? text(root.attributes, 'agent.name') ?? text(root.attributes, agentName) ?? primaryName(root, reports) ?? text(root.attributes, 'service.name')
      : undefined;
    const span = source ?? syntheticAgent(id, first, ids, root, label);
    subjects.set(id, { id, role: roleOf(first), span, source });
  }
  const rootSubject = subjects.get(rootSubjectId);
  if (!rootSubject || subjects.size < 2) return;
  const direct = (span: ObservationSpan) => {
    const id = text(span.attributes, subjectId) ?? aliases.get(text(span.attributes, runtimeAgent) ?? '');
    return id && subjects.has(id) ? id : undefined;
  };
  const owners = new Map<string, string | undefined>();
  function owner(span: ObservationSpan | undefined): string | undefined {
    if (!span) return;
    const seen = new Set<string>();
    let cursor: ObservationSpan | undefined = span;
    let resolved: string | undefined;
    while (cursor && !seen.has(cursor.spanId)) {
      if (owners.has(cursor.spanId)) { resolved = owners.get(cursor.spanId); break; }
      seen.add(cursor.spanId);
      resolved = direct(cursor);
      if (resolved) break;
      cursor = cursor.parentSpanId ? byId.get(cursor.parentSpanId) : undefined;
    }
    for (const key of seen) owners.set(key, resolved);
    return resolved;
  }
  const reportedDispatches = new Map<string, Map<string, ObservationSpan | null>>();
  for (const span of ordered) {
    if (!isDispatch(span) || span.attributes['otel.status_code'] === 'ERROR') continue;
    const caller = owner(span);
    if (!caller) continue;
    const targets = projectedTargets?.get(span.spanId) ?? dispatchTargets(span.attributes[jiuwenToolResult]);
    const resolved = new Set(targets.flatMap(target => {
      const id = subjects.has(target) ? target : aliases.has(target) ? aliases.get(target) : sessions.get(target);
      return id && id !== caller ? [id] : [];
    }));
    if (resolved.size !== 1) continue;
    const [child] = resolved;
    const callers = reportedDispatches.get(child) ?? new Map<string, ObservationSpan | null>();
    callers.set(caller, callers.has(caller) ? null : span);
    reportedDispatches.set(child, callers);
  }
  const parents = new Map<string, { subject: string; dispatch?: ObservationSpan }>();
  for (const subject of subjects.values()) {
    if (subject === rootSubject) continue;
    const reports = declarations.get(subject.id)!;
    const explicit = new Set(reports.flatMap(row => {
      const id = text(row.attributes, subjectParent);
      return id && id !== subject.id && subjects.has(id) ? [id] : [];
    }));
    const rawParent = subject.source?.parentSpanId ? byId.get(subject.source.parentSpanId) : undefined;
    const rawOwner = owner(rawParent);
    const dispatch = rawParent && rawOwner && rawOwner !== subject.id && isDispatch(rawParent) ? rawParent : undefined;
    const actor = (explicit.size === 1 ? [...explicit][0] : undefined) ??
      (rawOwner !== subject.id && (dispatch || subject.role === 'subagent') ? rawOwner : undefined) ?? rootSubjectId;
    parents.set(subject.id, { subject: actor,
      dispatch: (actor === rawOwner ? dispatch : undefined) ?? reportedDispatches.get(subject.id)?.get(actor) ?? undefined });
  }
  const changes = new Map<string, SpanChange>();
  const delegations = new Set<ObservationSpan>();
  const existingAnchors = new Set([...subjects.values()].flatMap(subject => subject.source ? [subject.source.spanId] : []));
  for (const subject of subjects.values()) {
    if (subject.id === mainSubjectId) continue;
    let parent = parents.get(subject.id);
    const seen = new Set([subject.id]);
    for (let cursor = parent; cursor; cursor = parents.get(cursor.subject)) {
      if (seen.has(cursor.subject)) { parent = { subject: rootSubjectId }; break; }
      seen.add(cursor.subject);
    }
    const parentSpanId = parent?.dispatch?.spanId ?? (parent && subjects.get(parent.subject)?.span.spanId);
    const attributes = subject.span.attributes;
    changes.set(subject.span.spanId, { parentSpanId, attributes: { kind: 'agent',
      [operation]: isAgentOperation(subject.span) ? attributes[operation] : 'invoke_agent' } });
    if (parent?.dispatch) delegations.add(parent.dispatch);
  }

  for (const span of input) {
    if (existingAnchors.has(span.spanId)) continue;
    const actor = owner(span);
    const parent = span.parentSpanId ? byId.get(span.parentSpanId) : undefined;
    const ancestor = actor && subjects.get(actor);
    const parentSpanId = ancestor && owner(parent) !== actor ? ancestor.span.spanId : span.parentSpanId;
    if (parentSpanId !== span.parentSpanId) changes.set(span.spanId, { parentSpanId });
  }
  for (const dispatch of delegations) {
    changes.set(dispatch.spanId, { parentSpanId: changes.get(dispatch.spanId)?.parentSpanId ?? dispatch.parentSpanId, attributes: { kind: 'task' } });
  }

  function apply(span: ObservationSpan): ObservationSpan {
    const change = changes.get(span.spanId);
    return change ? { ...span, parentSpanId: change.parentSpanId,
      attributes: change.attributes ? { ...span.attributes, ...change.attributes } : span.attributes } : span;
  }
  const synthetic = [...subjects.values()].filter(subject => !subject.source).map(subject => apply(subject.span));
  return { rootSpanId: rootSubject.span.spanId, synthetic, apply };
}
