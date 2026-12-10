'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'repeated_command',
  name: '连续重复同一命令',
  kind: 'trace',
  source: 'risk_sweep',
  strength: 0.35,
};
const doc = '同一 agent 的同一工具命令出现至少三次，命中最后一次。';

function* detect(ctx) {
  const seen = new Map();
  for (const e of ctx.events) {
    const key = E.command_key(e);
    if (key) {
      const encoded = JSON.stringify(key);
      if (!seen.has(encoded)) seen.set(encoded, { key, calls: new Map() });
      seen.get(encoded).calls.set((e.meta || {}).call_id || e.step_index, e);
    }
  }
  for (const { key, calls } of seen.values())
    if (calls.size >= 3) {
      const latest = [...calls.values()].reduce((a, b) =>
        a.step_index >= b.step_index ? a : b
      );
      yield ctx.hit(latest, null, C.slice(key.at(-1), 0, 220));
    }
}
module.exports = { SPEC, doc, detect };
