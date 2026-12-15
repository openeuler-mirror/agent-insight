'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'status_or_error',
  name: '报错或失败状态',
  kind: 'event',
  source: 'hard_error',
  strength: 0.7,
  hidden_in_view: true,
  merge_key: false,
};
const doc = '报错或失败状态：status=failure，或 error 字段非空。';

function* detect(e, ctx) {
  const err = C.str(e.error || '');
  if (C.str(e.status || '') === 'failure' || err)
    yield ctx.hit(e, err?.length ? 0.85 : 0.7, ctx.quote_for(e));
}
module.exports = { SPEC, doc, detect };
