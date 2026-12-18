'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'repeated_persistent_failure',
  name: '同一持久错误后原样重试',
  kind: 'trace',
  source: 'risk_sweep',
  strength: 0.7,
  merge_key: false,
};
const doc = '同一执行中，未观察到修复动作便重试，并再次收到同一类持久错误。';
const PERSISTENT_ERROR = C.rx(
  '^[^\\n]{0,220}(?:: command not found|\\b(?:ModuleNotFoundError|ImportError|SyntaxError|IndentationError):[^\\n]+|\\b[Ss]yntax error:[^\\n]+|: No such file or directory|: Permission denied)[.!]?$',
  'm'
);
const READ_ONLY = C.rx('(?:pwd|(?:ls|cat|head|tail|stat) [^;&|<>$`\\n]+)', '');
function* detect(ctx) {
  const previous = new Map();
  for (const event of ctx.events) {
    const key = E.command_key(event);
    if (!key) {
      if (E.tool_evidence(event)[0])
        previous.delete(JSON.stringify(E.execution_scope(event)));
      continue;
    }
    const scope = JSON.stringify(key.slice(0, -2)),
      command = key.at(-1);
    if (C.fullmatch(READ_ONLY, command)) continue;
    const callId = (event.meta || {}).call_id ?? null,
      result = E.tool_evidence(event)[2];
    if (
      !result &&
      !event.error &&
      !['success', 'failure'].includes(event.status)
    )
      continue;
    const failure =
        event.status === 'failure' || event.error || E.is_masked_failure(event),
      m = failure ? C.match(PERSISTENT_ERROR, E.error_evidence(event)) : null;
    if (!m) {
      previous.delete(scope);
      continue;
    }
    const signature = m[0].trim(),
      last = previous.get(scope);
    if (last && C.equal(last[0], key) && last[1] === signature) {
      if (last[2] && last[2] === callId) continue;
      if (!last[3]) yield ctx.hit(event, null, signature);
      previous.set(scope, [key, signature, callId, true]);
    } else previous.set(scope, [key, signature, callId, false]);
  }
}
module.exports = { SPEC, doc, detect };
