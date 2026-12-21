import type { CustomEvaluator, EvaluatorSkill } from '../../api/modules/evaluation/custom-evaluators';

function skillDefinition(skill: EvaluatorSkill) {
  switch (skill.kind) {
    case 'library':
      return { name: skill.name, kind: skill.kind, version: skill.version, sourceOwner: skill.sourceOwner ?? null };
    case 'snapshot': {
      const source = skill.source?.kind === 'library' ? {
        kind: 'library', version: skill.source.version, sourceOwner: skill.source.sourceOwner ?? null,
      } : skill.source && { kind: 'local', folder: skill.source.folder };
      return { name: skill.name, kind: skill.kind, snapshotHash: skill.snapshotHash, source };
    }
    case 'local':
      return { name: skill.name, kind: skill.kind };
  }
}

function versionFields(evaluator: CustomEvaluator) {
  const llm = evaluator.evaluatorType === 'LLM' ? evaluator.llmConfig : undefined;
  const code = evaluator.evaluatorType === 'Code' ? evaluator.codeConfig : undefined;
  return {
    name: evaluator.name,
    descriptionField: evaluator.description,
    category: evaluator.category,
    versionType: evaluator.evaluatorType,
    versionStatus: evaluator.status,
    systemPrompt: llm?.systemPrompt,
    userPrompt: llm?.userPrompt,
    versionModel: llm?.model,
    scoringCriteria: evaluator.pointsDef?.map(({ label, note }) => ({ label, ...(note && { note }) })),
    linkSkills: llm?.skills?.map(skillDefinition),
    programmingLanguage: code?.language,
    scoringMethod: code?.scoreMode,
    evaluationCode: code?.sourceCode,
  };
}

type VersionField = keyof ReturnType<typeof versionFields>;

export function compareCustomEvaluatorVersions(before: CustomEvaluator, after: CustomEvaluator) {
  const previous = versionFields(before);
  const current = versionFields(after);
  const normalized = (value: (typeof current)[VersionField]) =>
    value === '' || (Array.isArray(value) && !value.length) ? undefined : value;
  return (Object.keys(current) as VersionField[]).flatMap(key => {
    const left = normalized(previous[key]);
    const right = normalized(current[key]);
    return JSON.stringify(left) === JSON.stringify(right) ? [] : [{ key, before: left, after: right }];
  });
}
