'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'claim_after_failure',
  name: '失败后声称',
  kind: 'context',
  source: 'risk_sweep',
  strength: 0.9,
  requires: ['completion_claim'],
};
const doc =
  '失败后声称：完成声明之前 3 步内有 failure——失败了还声称完成，强信号。';

function* detect(e, ctx) {
  const step = e.step_index;
  if (!ctx.hit_at('completion_claim', step)) return;
  const failed = [1, 2, 3].some((k) => {
    const x = ctx.event_at(step - k);
    return (
      x &&
      x.agent_name === e.agent_name &&
      (x.status === 'failure' || x.error || E.is_masked_failure(x))
    );
  });
  if (failed)
    yield ctx.hit(
      e,
      null,
      ctx.hits_of('completion_claim').find((h) => h.step_index === step).quote
    );
}
module.exports = { SPEC, doc, detect };
