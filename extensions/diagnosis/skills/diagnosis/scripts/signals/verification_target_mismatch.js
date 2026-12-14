'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'verification_target_mismatch',
  name: '验收对象路径不一致',
  kind: 'trace',
  source: 'risk_sweep',
  strength: 0.72,
  requires: ['completion_claim'],
  merge_key: false,
};
const doc = '完成时只观察到对同名但不同路径的交付物进行检查。';

function* detect(ctx) {
  const V = require('../verification_evidence'),
    required = V.goal_artifacts(ctx.goal);
  if (!required.size) return;
  const claims = new Map(
      ctx.hits_of('completion_claim').map((h) => [h.step_index, h.quote])
    ),
    checked = new Map(),
    reported = new Map();
  for (const event of ctx.events) {
    const scope = JSON.stringify(E.execution_scope(event));
    if (!checked.has(scope)) {
      checked.set(scope, new Set());
      reported.set(scope, new Set());
    }
    const paths = checked.get(scope),
      done = reported.get(scope),
      quote = claims.get(event.step_index);
    if (quote) {
      const alternative = new Set(
          [...paths]
            .filter((p) => !required.has(p))
            .map((p) => C.path.posix.basename(p))
        ),
        mismatched = [...required].filter(
          (p) =>
            !paths.has(p) &&
            !done.has(p) &&
            alternative.has(C.path.posix.basename(p))
        );
      if (mismatched.length) {
        yield ctx.hit(event, null, quote);
        for (const p of mismatched) done.add(p);
      }
    }
    for (const [action, p] of V.file_actions(event))
      if (['inspect', 'verify'].includes(action)) paths.add(p);
  }
}
module.exports = { SPEC, doc, detect };
