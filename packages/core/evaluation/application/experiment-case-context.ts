import type { DatasetCase, DatasetValue } from '../interfaces/dataset-service';
import type { EvaluationCapability, EvaluationCaseContext } from '../interfaces/evaluation-service';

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

export function readExperimentCaseInputs(item?: DatasetCase, targetSkill?: string) {
  const values = item?.values;
  if (!values) return {};
  const caseContext = readExperimentCaseContext(values);
  return {
    ...(caseContext && { caseContext }),
    ...(Array.isArray(values.turns) && { conversation: values.turns }),
    ...(typeof values.should_trigger === 'boolean' && targetSkill && {
      skillTrigger: { expected: values.should_trigger, skillName: targetSkill },
    }),
    ...(typeof values.fault_injection_type === 'string' && {
      faultInjectionType: values.fault_injection_type,
    }),
  };
}
