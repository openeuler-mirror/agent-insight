'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'missing_expected_output',
  name: '工具无输出',
  kind: 'event',
  source: 'risk_sweep',
  strength: 0.35,
  routable: false,
  merge_key: false,
};
const doc = '工具已返回，但返回中没有正文。';

function* detect(event, ctx) {
  const output = event.output;
  if (output == null || C.str(event.error || '').trim()) return;
  const meta = event.meta || {},
    standalone = event.event_type === 'tool_result' || meta.role === 'tool';
  if (!standalone && !(meta.tool && output.includes('\n->'))) return;
  const result = E.tool_evidence(event)[2].trim();
  if (
    !result ||
    result.toLowerCase() === '(command executed successfully with no output)' ||
    require('../verification_evidence').empty_result_wrapper(result)
  )
    yield ctx.hit(event, null, result);
}
module.exports = { SPEC, doc, detect };
