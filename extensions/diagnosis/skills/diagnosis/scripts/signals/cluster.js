'use strict';
const C = require('../_common');
const E = require('../signal_engine');
const SPEC = { id: 'cluster', name: '失败集群', kind: 'post_merge' };
const doc =
  '失败集群：一个候选并入了相邻（相差 ≤2 步）且共享信号的步骤，cluster_size > 1。';

function* detect(cand, ctx) {
  if ((cand.cluster_size ?? 0) > 1) yield 'cluster';
}
module.exports = { SPEC, doc, detect };
