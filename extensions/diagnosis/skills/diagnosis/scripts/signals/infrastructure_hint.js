'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = {
  id: 'infrastructure_hint',
  name: '基础设施异常',
  kind: 'post_merge',
};
const doc =
  '基础设施异常：候选所在步的文本含超时 / 被杀 / 限流 / 429 / 503 / 连接被拒。';
const INFRA_RE = C.rx(
  '\\b(?:timed out|connection refused|rate limit(?:ed| exceeded)?|HTTP(?:/\\d(?:\\.\\d)?)?\\s+(?:429|503)|429 Too Many Requests|503 Service Unavailable)\\b',
  'i'
);
function* detect(cand, ctx) {
  if (C.match(INFRA_RE, E.error_evidence(ctx.event_of(cand))))
    yield 'infrastructure_hint';
}
module.exports = { SPEC, doc, detect };
