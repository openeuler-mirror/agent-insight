'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'timeout_killed',
  name: '超时被杀',
  kind: 'event',
  source: 'hard_error',
  strength: 0.6,
};
const doc = '超时被终止：明确的采集标记或执行器返回。';
const TIMEOUT = C.rx(
  '^\\s*\\[?(?:execution|command|process|tool call) timed out\\b.*$|^\\s*timeout:.*(?:terminated|killed)\\b.*$',
  'im'
);
function* detect(e, ctx) {
  const m = C.match(TIMEOUT, E.error_evidence(e));
  if ((e.meta || {}).observed_signal === 'timeout_killed' || m)
    yield ctx.hit(e, null, m ? m[0].trim() : ctx.quote_for(e));
}
module.exports = { SPEC, doc, detect };
