import type { ObservationSpan } from '../../observation/interfaces/trace-service';
import type { DiagnosisSkillBaseline } from '../interfaces/diagnosis-service';

type SkillRef = { name: string; version?: number };
type DelegatedAgent = { spanId: string; agentName?: string; spanIds: string[]; skills: SkillRef[] };
export type WorkflowDelegation = { anchorSpanId: string; spanIds: string[]; agents: DelegatedAgent[] };

function text(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() && value.length <= 200) return value.trim();
  }
}

function object(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

function skillRef(name: string | undefined, version: unknown): SkillRef[] {
  if (!name) return [];
  const number = typeof version === 'string' && /^v?\d+$/.test(version) ? Number(version.replace(/^v/, '')) : version;
  return [{ name, ...(typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? { version: number } : {}) }];
}

function skillFromArgument(value: unknown) {
  if (typeof value === 'string') return skillRef(text(value), undefined);
  const args = object(value);
  return skillRef(text(args.name, args.skill, args.skillName, args.skill_name), args.version ?? args.skillVersion ?? args.skill_version);
}

function argumentsOf(span: ObservationSpan) {
  const raw = span.attributes['gen_ai.tool.call.arguments'] ?? span.attributes.arguments ?? span.attributes.input;
  if (typeof raw !== 'string') return object(raw);
  if (raw.length > 16_000) return {};
  try { return object(JSON.parse(raw)); } catch { return {}; }
}

function toolName(span?: ObservationSpan) {
  if (!span || (span.attributes.kind !== 'tool' && span.attributes['gen_ai.operation.name'] !== 'execute_tool')) return;
  return text(span.attributes['gen_ai.tool.name'], span.attributes.toolName, span.name);
}

function isDelegatingTool(span?: ObservationSpan) {
  return ['task', 'subagent'].includes(toolName(span) ?? '');
}

function requestedChildSkills(span?: ObservationSpan) {
  if (!span || !isDelegatingTool(span)) return [];
  const args = argumentsOf(span);
  const values = args.load_skills ?? args.loadSkills;
  return Array.isArray(values) ? values.slice(0, 20).flatMap(skillFromArgument) : [];
}

function distinctSkills(refs: SkillRef[]) {
  const unique = new Map(refs.map(ref => [JSON.stringify([ref.name, ref.version]), ref]));
  const pinnedNames = new Set(refs.filter(ref => ref.version !== undefined).map(ref => ref.name));
  return [...unique.values()].filter(ref => ref.version !== undefined || !pinnedNames.has(ref.name));
}

export function skillFromParentDelegation(parent?: ObservationSpan): DiagnosisSkillBaseline | undefined {
  const refs = distinctSkills(requestedChildSkills(parent));
  const ref = refs[0];
  if (refs.length === 1 && ref.version !== undefined) return { name: ref.name, version: ref.version };
}

export function recordedWorkflowDelegations(spans: readonly ObservationSpan[], agentSpanIds: ReadonlySet<string>, rootSpanId: string) {
  const byId = new Map(spans.map(span => [span.spanId, span]));
  const scopes = new Map<string, string[]>();
  for (const span of spans) {
    const path = new Set<string>();
    let id: string | undefined = span.spanId;
    while (id && id !== rootSpanId && !path.has(id)) {
      path.add(id);
      id = byId.get(id)?.parentSpanId;
    }
    if (id === rootSpanId) scopes.set(span.spanId, [...path]);
  }
  const agents = new Map<string, { anchorSpanId: string; agent: DelegatedAgent }>();
  for (const span of spans) {
    if (!agentSpanIds.has(span.spanId) || span.spanId === rootSpanId || !scopes.has(span.spanId)) continue;
    const parent = byId.get(span.parentSpanId ?? '');
    const anchorSpanId = parent && isDelegatingTool(parent) ? parent.spanId : span.spanId;
    const attrs = span.attributes;
    agents.set(span.spanId, { anchorSpanId, agent: {
      spanId: span.spanId,
      agentName: text(attrs['gen_ai.agent.name'], attrs['agent.name'], attrs.subagentName, span.name),
      spanIds: [],
      skills: [...requestedChildSkills(parent), ...skillRef(text(attrs['skill.name'], attrs['gen_ai.skill.name'], attrs.skillName, attrs.skill),
        attrs['skill.version'] ?? attrs.skillVersion)],
    } });
  }
  const delegations = new Map<string, WorkflowDelegation>();
  const anchors = new Set([...agents.values()].map(item => item.anchorSpanId));
  for (const span of spans) {
    const path = scopes.get(span.spanId);
    if (!path) continue;
    const anchor = path.filter(id => anchors.has(id)).at(-1);
    if (!anchor) continue;
    const group: WorkflowDelegation = delegations.get(anchor) ?? { anchorSpanId: anchor, spanIds: [], agents: [] };
    group.spanIds.push(span.spanId);
    const member = agents.get(span.spanId);
    if (member) group.agents.push(member.agent);
    for (const owner of path) agents.get(owner)?.agent.spanIds.push(span.spanId);
    if (['skill', 'load_skill'].includes(toolName(span) ?? '')) {
      const owner = path.find(id => agents.has(id));
      const ref = agents.get(owner ?? '')?.agent;
      if (ref) ref.skills.push(...skillFromArgument(argumentsOf(span)));
    }
    delegations.set(anchor, group);
  }
  for (const { agent } of agents.values()) agent.skills = distinctSkills(agent.skills);
  return [...delegations.values()];
}
