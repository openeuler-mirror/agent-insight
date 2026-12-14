import { createHash } from 'node:crypto';
import type { DatasetCase, DatasetValue } from '../interfaces/dataset-service';
import type { EvaluationCapability, EvaluationCaseContext } from '../interfaces/evaluation-service';
import type { CaseResult } from '../interfaces/experiment-service';

export function savedExecutionOutput(results: readonly CaseResult[]): string | undefined {
  const saved = results.find(row => typeof row.actualOutput === 'string')?.actualOutput;
  if (saved !== undefined) return saved;
  const legacy = results.find(row => row.status === 'scored' && row.evaluator.key === 'preset-text-exact-match' &&
    row.evaluator.version === '1.0.0' && row.evidence?.metric === 'Exact Match');
  const output = legacy?.evidence?.rawOutput;
  return typeof output === 'string' ? output : undefined;
}

function unpack(value: DatasetValue | undefined): DatasetValue | undefined {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value) as DatasetValue; }
  catch { return undefined; }
}

function readCapabilities(input: DatasetValue | undefined): EvaluationCapability[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const result: EvaluationCapability[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    const data = item && typeof item === 'object' && !Array.isArray(item) ? item : undefined;
    const rawName = typeof item === 'string' ? item : data?.name;
    if (typeof rawName !== 'string' || !rawName.trim()) return undefined;
    const name = rawName.trim();
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    result.push({
      name,
      ...(typeof data?.description === 'string' && { description: data.description }),
      ...(data?.inputSchema !== undefined && { inputSchema: data.inputSchema }),
    });
  }
  return result;
}

export function readExperimentCaseContext(values: Record<string, DatasetValue>): EvaluationCaseContext | undefined {
  const toolsValue = unpack(values.available_tools);
  const wrapped = toolsValue && typeof toolsValue === 'object' && !Array.isArray(toolsValue) ? toolsValue : undefined;
  const availableTools = readCapabilities(wrapped?.availableTools ?? toolsValue);
  if (!availableTools) return undefined;
  const skillsValue = wrapped?.availableSkills ?? unpack(values.available_skills);
  const availableSkills = skillsValue == null ? undefined : readCapabilities(skillsValue);
  if (skillsValue != null && !availableSkills) return undefined;
  return { availableTools, ...(availableSkills && { availableSkills }) };
}

export function readExperimentCaseInputs(item?: DatasetCase, targetSkill?: string, reference?: string, datasetId?: string) {
  const values = item?.values;
  if (!values) return {};
  const caseContext = readExperimentCaseContext(values);
  const rawPoints = unpack(item.rootCauses ?? values.root_causes ?? values.rootCauses);
  const referencePoints = Array.isArray(rawPoints) ? rawPoints.flatMap(point =>
    typeof point === 'string' ? [point] : point && typeof point === 'object' && 'content' in point &&
    typeof point.content === 'string' ? [point.content] : []).filter(text => text.trim()) : [];
  const meta = unpack(item.rootCauseMeta ?? values.rootCauseMeta ?? values.root_cause_meta);
  const answer = reference ?? item.expectedOutput;
  const cacheMatches = meta && typeof meta === 'object' && !Array.isArray(meta) &&
    answer === item.expectedOutput && meta.expectedOutputHash ===
      createHash('sha256').update(answer.trim()).digest('hex').slice(0, 16);
  const cached = cacheMatches && meta.status === 'empty' ? []
    : cacheMatches && meta.status === 'ready' && referencePoints.length ? referencePoints : undefined;
  return {
    ...(datasetId && answer === item.expectedOutput && { referenceDatasetId: datasetId }),
    ...(cached && { referencePoints: cached }),
    ...(item?.evaluationFocus && { evaluationFocus: item.evaluationFocus }),
    ...(item?.trajectory && { referenceTrajectory: item.trajectory }),
    ...(caseContext && { caseContext }),
    ...(Array.isArray(values.turns) && { conversation: values.turns }),
    ...(typeof values.should_trigger === 'boolean' && targetSkill && {
      skillTrigger: { expected: values.should_trigger, skillName: targetSkill,
        ...(values.triggerDecision !== undefined && { frozenDecision: values.triggerDecision }),
        ...(typeof values.trigger_rationale === 'string' && { reason: values.trigger_rationale }) },
    }),
    ...(typeof values.fault_injection_type === 'string' && {
      faultInjectionType: values.fault_injection_type,
    }),
  };
}
