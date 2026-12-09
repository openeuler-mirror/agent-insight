'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'masked_failure',
  name: '掩盖的失败',
  kind: 'event',
  source: 'hard_error',
  strength: 0.7,
};
const doc = '工具结果中出现明确的失败证据，结构化状态为成功或未知。';

function* detect(e, ctx) {
  if (E.is_masked_failure(e)) yield ctx.hit(e, null, ctx.quote_for(e));
}
module.exports = { SPEC, doc, detect };
