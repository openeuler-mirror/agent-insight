'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'harness_reject',
  name: '提交被框架拒绝',
  kind: 'event',
  source: 'hard_error',
  strength: 0.4,
};
const doc =
  '提交被框架拒绝：报错原文含 found 0 actions / rejected / invalid response。';
const HARNESS_RE = C.rx(
  '\\bfound 0 actions\\b|\\b(?:submission|action|response) (?:was )?rejected\\b|\\binvalid (?:agent |tool )?response\\b|^\\s*ERROR: Cannot execute multiple commands at once\\.',
  'im'
);
function* detect(e, ctx) {
  const m = C.match(HARNESS_RE, E.error_evidence(e));
  if (m) yield ctx.hit(e, null, m[0]);
}
module.exports = { SPEC, doc, detect };
