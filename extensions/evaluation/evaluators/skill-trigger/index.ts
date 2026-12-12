import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asEvaluatorResult } from '../judge';
import { observedSkills } from '../skill-evidence';
import { asRecord, firstText, readPinnedSpans, structuredValue, traceRoot } from '../trace-evidence';
import { evaluateSkillTriggerAnalysis, SKILL_TRIGGER_ANALYZER_EVALUATOR_ID } from './analysis';

const identity = { key: SKILL_TRIGGER_ANALYZER_EVALUATOR_ID, version: '1.0.0' };

const skillTrigger: Evaluator = {
  ...identity,
  required: ['trajectory'],
  async evaluate(context, input, reader) {
    const target = input.skillTrigger;
    if (!target?.skillName?.trim() || typeof target.expected !== 'boolean') {
      return { caseId: input.caseId, evaluator: identity, status: 'unscored',
        failureCode: 'SKILL_TRIGGER_ANNOTATION_REQUIRED', reason: '触发分析 Case 缺少 Skill 或 should_trigger 标注。' };
    }
    const spans = await readPinnedSpans(context, input, reader);
    if (!spans.length && !target.decision) {
      return asEvaluatorResult(identity, input.caseId, { summary: '缺少固定的 Trace，无法确认 Skill 触发结果。' });
    }
    const names = observedSkills(spans).map(([name]) => name);
    let decision = target.decision;
    const root = traceRoot(spans)?.attributes;
    const saved = target.frozenDecision !== undefined ? target.frozenDecision : root?.triggerDecision;
    if (saved !== undefined) {
      const frozen = asRecord(structuredValue(saved));
      const sessionId = firstText(root?.['task.id'], root?.taskId, root?.['agent_insight.task_id']);
      if (!sessionId || frozen.sessionId !== sessionId || !firstText(frozen.actualModel) || typeof frozen.triggered !== 'boolean' ||
          (frozen.competingSkill !== null && typeof frozen.competingSkill !== 'string')) {
        return asEvaluatorResult(identity, input.caseId, { summary: '固定的 Skill 路由判定与执行记录不一致。' });
      }
      decision = { triggered: frozen.triggered, competingSkill: frozen.competingSkill ?? undefined };
    }
    const skillTriggered = decision?.triggered ?? names.includes(target.skillName);
    const result = evaluateSkillTriggerAnalysis({ shouldTrigger: target.expected, skillTriggered, reason: target.reason,
      facts: { runsTotal: 1, runsTriggered: Number(skillTriggered), competingSkill: decision ? decision.competingSkill : names.find(name => name !== target.skillName) } });
    return asEvaluatorResult(identity, input.caseId, { ...result, evidence: { evaluatorCategory: 'res' } });
  },
};

export default skillTrigger;
