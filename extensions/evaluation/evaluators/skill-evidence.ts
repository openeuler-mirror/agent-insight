import type { EvaluatedSkill } from '../../../packages/core/evaluation/interfaces/evaluation-service';
export type { EvaluatedSkill } from '../../../packages/core/evaluation/interfaces/evaluation-service';
import type { CallContext } from '../../../packages/core/foundation/common/context/call-context';
import type { ObservationSpan } from '../../../packages/core/observation/interfaces/trace-service';
import { enclosingAgent, firstText, isAgentSpan, isToolSpan, toolIdentity, toolStatus, traceRoot } from './trace-evidence';

type SkillFlow = import('../../../packages/core/optimization/interfaces/skill-optimization-service').SkillWorkflowDefinition;

export function skillKeyActions(flow: SkillFlow) {
  return flow.steps.map(step => {
    const common = { id: step.id, content: step.name };
    const loop = flow.loopGroups?.find(group => group.bodyStepIds.includes(step.id));
    if (loop) return { ...common, weight: 1, controlFlowType: 'loop', groupId: loop.id, loopCondition: loop.loopCondition,
      expectedMinCount: loop.expectedMinCount, expectedMaxCount: loop.expectedMaxCount };
    for (const group of flow.conditionalGroups ?? []) {
      const branch = group.branches.find(branch => branch.stepIds.includes(step.id));
      if (branch) return { ...common, weight: 1 / group.branches.length, controlFlowType: 'conditional', groupId: group.id,
        condition: group.condition, branchLabel: branch.label };
    }
    return { ...common, weight: step.isOptional ? 0 : 1, controlFlowType: step.isOptional ? 'optional' : 'required' };
  });
}

export type ReadEvaluatedSkill = (context: CallContext, name: string, version: number | undefined,
  withActions: boolean) => Promise<EvaluatedSkill | undefined>;

export function observedSkills(spans: readonly ObservationSpan[]) {
  const targets = new Map<string, number | undefined>();
  const root = traceRoot(spans);
  function add(value: unknown, version?: unknown) {
    if (typeof value !== 'string' || !value.trim()) return;
    const number = Number(version);
    if (Number.isSafeInteger(number) && number > 0) targets.set(value.trim(), number);
    else if (!targets.has(value.trim())) targets.set(value.trim(), undefined);
  }
  for (const span of spans) {
    const a = span.attributes;
    if (isToolSpan(span)) {
      if (['completed', 'success', 'succeeded', 'done', 'ok'].includes(toolStatus(span)?.toLowerCase() ?? '')) {
        add(toolIdentity(span).skillName, a['skill.version'] ?? a.skillVersion);
      }
    } else {
      add(firstText(a['gen_ai.skill.name'], a['skill.name'], a.skillName, a.skill), a['skill.version'] ?? a.skillVersion);
      if (Array.isArray(a.invokedSkills)) for (const item of a.invokedSkills) {
        if (typeof item === 'string') add(item);
        else if (item && typeof item === 'object' && 'name' in item) add(item.name, 'version' in item ? item.version : undefined);
      }
    }
  }
  const primary = root && firstText(root.attributes.skill, root.attributes['skill.name']);
  return primary && targets.has(primary)
    ? [[primary, targets.get(primary)] as const, ...[...targets].filter(([name]) => name !== primary)] : [...targets];
}

export function primarySkill(spans: readonly ObservationSpan[]) {
  const root = traceRoot(spans);
  if (!root) return;
  const tree = new Map(spans.map(span => [span.spanId, span]));
  return observedSkills(spans.filter(span => {
    const owner = enclosingAgent(span, tree);
    return span === root || (!isAgentSpan(span) && (!owner || owner === root));
  }))[0];
}

export async function readObservedSkills(context: CallContext, spans: readonly ObservationSpan[],
  read: ReadEvaluatedSkill | undefined, withActions: boolean) {
  const primary = primarySkill(spans);
  if (!read || !primary) return [];
  const skill = await read(context, primary[0], primary[1], withActions);
  return skill ? [{ ...skill, content: skill.content.slice(0, 12_000) }] : [];
}
