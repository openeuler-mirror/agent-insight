'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'recovered',
  name: '失败后已恢复',
  kind: 'post_merge',
  marker: true,
  routable: false,
};
const doc = '标记同一命令的失败随后有成功复跑的候选。';

function* detect(cand, ctx) {
  const failed = ctx.events.filter(
    (e) =>
      cand.cluster_steps.includes(e.step_index) &&
      (e.status === 'failure' || e.error || E.is_masked_failure(e))
  );
  const pending = new Map();
  for (const e of failed) {
    const key = E.command_key(e);
    if (key) pending.set(JSON.stringify(key), e.step_index);
  }
  for (const later of ctx.events) {
    const key = JSON.stringify(E.command_key(later));
    if (
      pending.has(key) &&
      later.step_index > pending.get(key) &&
      later.status === 'success' &&
      !later.error &&
      !E.is_masked_failure(later)
    )
      pending.delete(key);
  }
  if (failed.length && !pending.size && failed.every((e) => E.command_key(e)))
    yield true;
}
module.exports = { SPEC, doc, detect };
