'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'claim_without_recent_verification',
  name: '声明后无验证',
  kind: 'context',
  source: 'risk_sweep',
  strength: 0.75,
  requires: ['completion_claim', 'claim_after_failure'],
};
const doc =
  '声明后无验证：完成声明之前 3 步里，没有任何一步是带验证字样（test / verify / check …）的成功步骤。';
const VERIFY_RE = C.rx(
  '\\b(pytest|test|verify|check|assert|lint|build|curl|wget|probe|status|health)\\b',
  'i'
);
function* detect(e, ctx) {
  const step = e.step_index;
  if (
    !ctx.hit_at('completion_claim', step) ||
    ctx.hit_at('claim_after_failure', step)
  )
    return;
  const verified = [1, 2, 3].some((k) => {
    const x = ctx.event_at(step - k);
    return (
      x &&
      x.status === 'success' &&
      !x.error &&
      x.agent_name === e.agent_name &&
      !E.is_masked_failure(x) &&
      C.match(VERIFY_RE, E.tool_evidence(x)[1])
    );
  });
  if (!verified)
    yield ctx.hit(
      e,
      null,
      ctx.hits_of('completion_claim').find((h) => h.step_index === step).quote
    );
}
module.exports = { SPEC, doc, detect };
