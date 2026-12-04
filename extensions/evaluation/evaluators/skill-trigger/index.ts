import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asEvaluatorResult } from '../judge';
import { firstText, isToolSpan, readPinnedSpans, toolIdentity, toolStatus } from '../trace-evidence';
import { evaluateSkillTriggerAnalysis, SKILL_TRIGGER_ANALYZER_EVALUATOR_ID } from './analysis';

const identity = { key: SKILL_TRIGGER_ANALYZER_EVALUATOR_ID, version: '1.0.0' };

const skillTrigger: Evaluator = {
  ...identity,
  required: ['trajectory'],
  async evaluate(context, input, reader) {
    const target = input.skillTrigger;
    if (!target?.skillName?.trim()) {
      return asEvaluatorResult(identity, input.caseId, { summary: '触发分析 Case 缺少 Skill 或 should_trigger 标注。' });
    }
    const spans = await readPinnedSpans(context, input, reader);
    if (!spans.length) {
      return asEvaluatorResult(identity, input.caseId, { summary: '缺少固定的 Trace，无法确认 Skill 触发结果。' });
    }
    const skillTriggered = spans.some(span => {
      if (isToolSpan(span)) {
        return toolIdentity(span).skillName === target.skillName &&
          ['completed', 'success', 'succeeded', 'done', 'ok'].includes(toolStatus(span)?.toLowerCase() ?? '');
      }
      const attrs = span.attributes;
      const skill = firstText(attrs['gen_ai.skill.name'], attrs['skill.name'], attrs.skillName, attrs.skill);
      const skills = attrs.invokedSkills;
      return skill === target.skillName || (Array.isArray(skills) && skills.includes(target.skillName));
    });
    return asEvaluatorResult(identity, input.caseId, evaluateSkillTriggerAnalysis({ shouldTrigger: target.expected, skillTriggered }));
  },
};

export default skillTrigger;
