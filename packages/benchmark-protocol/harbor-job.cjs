'use strict'

const runIdentity = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const taskIdentity = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127})?$/
const digest = /^[a-f0-9]{64}$/

function validateHarborJob(plan, leaderRunId) {
  if (!plan || typeof plan !== 'object' || plan.source !== 'snapshot') throw new Error('Harbor Job 需要本地题集快照')
  if ([plan.hub, plan.benchmarkKey].some(value => value != null && (typeof value !== 'string' || value.length > 512))) {
    throw new Error('Harbor Job 题集来源无效')
  }
  if (!Number.isSafeInteger(plan.executionConcurrency) || plan.executionConcurrency < 1 || plan.executionConcurrency > 1000) {
    throw new Error('Harbor Job 执行并发无效')
  }
  const timeout = plan.agentTimeoutOverrideSeconds
  if (timeout != null && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 86400)) {
    throw new Error('Harbor Job 作答时限无效')
  }
  if (!Array.isArray(plan.cases) || plan.cases.length < 1 || plan.cases.length > 10000) throw new Error('Harbor Job 缺少选题')
  const runIds = new Set()
  const taskIds = new Set()
  for (const item of plan.cases) {
    if (!item || typeof item.runId !== 'string' || !runIdentity.test(item.runId)
      || typeof item.taskId !== 'string' || !taskIdentity.test(item.taskId)
      || typeof item.publicHash !== 'string' || !digest.test(item.publicHash)
      || typeof item.datasetVersion !== 'string' || !digest.test(item.datasetVersion)
      || item.datasetVersion !== plan.cases[0].datasetVersion
      || runIds.has(item.runId) || taskIds.has(item.taskId)) throw new Error('Harbor Job 题目身份或快照无效')
    runIds.add(item.runId)
    taskIds.add(item.taskId)
  }
  if (!runIds.has(leaderRunId)) throw new Error('Harbor Job 与执行指令不匹配')
}

module.exports = { validateHarborJob }
