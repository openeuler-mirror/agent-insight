import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asEvaluatorResult, evidenceText } from '../judge';
import { readPinnedSpans } from '../trace-evidence';
import { normalizeConversationTurns } from './conversation';
import { replayConversation } from './evidence';
import { CONVERSATION_RULES_EVALUATOR_ID, evaluateConversationRules } from './rules';

const identity = { key: CONVERSATION_RULES_EVALUATOR_ID, version: '1.0.0' };
const conversationRules: Evaluator = {
  ...identity,
  required: ['trajectory'],
  async evaluate(context, input, reader) {
    if (input.conversation === undefined) {
      return asEvaluatorResult(identity, input.caseId, { summary: '不适用：Case未配置逐轮业务规则。' });
    }
    const turns = normalizeConversationTurns({ input: input.taskInput ?? '', expectedOutput: evidenceText(input.reference), turns: input.conversation });
    const spans = await readPinnedSpans(context, input, reader);
    const graded = await evaluateConversationRules(turns, replayConversation(spans));
    return asEvaluatorResult(identity, input.caseId, graded);
  },
};

export default conversationRules;
