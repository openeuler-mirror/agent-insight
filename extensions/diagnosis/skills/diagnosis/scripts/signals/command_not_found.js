'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'command_not_found',
  name: '命令不存在',
  kind: 'event',
  source: 'hard_error',
  strength: 0.55,
};
const doc = '命令不存在：明确的采集标记或工具返回。';
const COMMAND_NOT_FOUND = C.rx(
  '^\\s*(?:[^\\n]*:\\s*command not found|\\(command not found in terminal output\\))\\s*$',
  'im'
);
function* detect(e, ctx) {
  const m = C.match(COMMAND_NOT_FOUND, E.error_evidence(e));
  if ((e.meta || {}).observed_signal === 'command_not_found' || m)
    yield ctx.hit(e, null, m ? m[0].trim() : ctx.quote_for(e));
}
module.exports = { SPEC, doc, detect };
