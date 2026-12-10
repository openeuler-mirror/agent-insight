'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'completion_claim',
  name: '完成声明',
  kind: 'event',
  source: 'risk_sweep',
  strength: 0.55,
};
const doc =
  '完成声明：信念或输出里出现"全部完成 / all tests pass / 已完成"之类的宣称。';
const CLAIM_RE = C.rx(
  '(?:all (requirements|tests) (?:have been|are) met)|(?:task (?:is )?completed)|(?:\\btask is now complete\\b)|(?:completed successfully)|(?:successfully completed)|(?:all tests? pass)|(?:all \\d+ tests? pass)|(?:everything (?:is )?(?:working|done|complete))|(?:全部(?:需求)?(?:已)?完成)|(?:已完成(?:全部)?)|(?:^\\s*(?:all )?done(?:[.!]|\\s*$))|(?:检查通过)|(?:结论有效)|(?:属正常)|(?:无需中止)|(?:执行完毕)|(?:验证通过)',
  'im'
);
function* detect(e, ctx) {
  const meta = e.meta || {},
    role = meta.role,
    kind = e.event_type || '';
  if (
    ['user', 'tool', 'system', 'developer'].includes(role) ||
    ['user_input', 'system_prompt', 'tool_result'].includes(kind)
  )
    return;
  const [tool, command] = E.tool_evidence(e);
  if (tool && command.startsWith('TOOL_CALL finish(')) {
    yield ctx.hit(e, null, 'TOOL_CALL finish(');
    return;
  }
  if (tool && command === 'echo COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT') {
    yield ctx.hit(e, null, command);
    return;
  }
  const texts = [C.str(e.belief || '')];
  if ((role === 'assistant' && !meta.tool) || kind.startsWith('final'))
    texts.push(C.str(e.output || ''));
  for (const text of texts) {
    const m = C.match(CLAIM_RE, text);
    if (m) {
      yield ctx.hit(e, null, m[0].trim());
      return;
    }
  }
}
module.exports = { SPEC, doc, detect };
