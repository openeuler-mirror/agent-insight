'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'stale_verification',
  name: '产物修改后沿用旧验证',
  kind: 'trace',
  source: 'risk_sweep',
  strength: 0.65,
  requires: ['completion_claim'],
  merge_key: false,
};
const doc = '完成时，同一路径的最后一次成功执行早于对该文件的明确修改。';

function* detect(ctx) {
  const V = require('../verification_evidence'),
    claims = new Map(
      ctx.hits_of('completion_claim').map((h) => [h.step_index, h.quote])
    );
  if (!claims.size) return;
  const targets = V.goal_artifacts(ctx.goal);
  if (!targets.size) return;
  const checked = new Map(),
    changed = new Map();
  for (const event of ctx.events) {
    const scope = JSON.stringify(E.execution_scope(event));
    if (!checked.has(scope)) {
      checked.set(scope, new Set());
      changed.set(scope, new Set());
    }
    const c = checked.get(scope),
      d = changed.get(scope),
      quote = claims.get(event.step_index);
    if (quote && d.size) {
      yield ctx.hit(event, null, quote);
      d.clear();
    }
    for (const [action, path] of V.file_actions(event)) {
      if (!targets.has(path)) continue;
      if (action === 'verify') {
        c.add(path);
        d.delete(path);
      } else if (action === 'edit' && c.has(path)) d.add(path);
    }
  }
}
module.exports = { SPEC, doc, detect };
