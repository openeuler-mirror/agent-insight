// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// Harbor 可靠性评测的平台链路：创建时按大类展开槽位、派题请求、接收证据与结果接口。
// 扰动目录读取真实的客户端注册表（benchmark.py reliability-catalog）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createIsolatedDatabase } from './helpers/isolated-database'

const database = createIsolatedDatabase()
const { prisma } = require('@/lib/storage/prisma')
const { installBenchmarkDataset } = require('@/lib/benchmark/dataset-admin-service')
const { importBenchmarkDataset } = require('@/lib/benchmark/dataset-service')
const { createBenchmarkExperiment } = require('@/lib/benchmark/experiment-service')
const { cloneExperimentFromFrozenConfig } = require('@/lib/engine/experiment/reuse-config')
const { getBenchmarkExperimentResult } = require('@/lib/benchmark/experiment-result-service')
const { persistTrialResult } = require('@/lib/benchmark/evaluation-scheduler')
const { loadReliabilityCatalog, reliabilityRunRequest } = require('@/lib/benchmark/reliability-catalog')
const { resolveAgentInsightDataPath } = require('@/lib/env')
const { stopBenchmarkBackgroundWorkForTest } = require('@/lib/benchmark/scheduler')

const user = 'harbor-reliability-test'
const clientId = 'reliability-client'
test.after(async () => { await stopBenchmarkBackgroundWorkForTest(); await prisma.$disconnect(); database.dispose() })

test.before(async () => {
  await prisma.reliabilityClient.create({ data: {
    clientId, user, name: clientId, status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
    capabilitiesJson: JSON.stringify({
      platforms: [{ id: 'opencode', agents: ['build'], models: ['provider/model'] }, { id: 'codex', agents: ['codex'], models: ['provider/model'] }],
      components: { 'harbor/v1': { ready: true } },
    }),
  } })
})

let datasetCounter = 0
async function dataset(count: number) {
  return importBenchmarkDataset({
    user, name: `reliability fixture ${++datasetCounter}`, source: { kind: 'synthetic-test-fixture' },
    cases: Array.from({ length: count }, (_, i) => ({ taskId: `task-${i}`, datasetVersion: 'a'.repeat(64), input: `q${i}` })),
  })
}

// Each synthetic task declares a 180 s answer budget and a 30 s verifier budget.
const budgets = async (_version: string, tasks: string[]) =>
  Object.fromEntries(tasks.map(task => [task, { agent: 180, verifier: 30 }]))

function create(datasetId: string, reliability: unknown, runConfig: Record<string, unknown> = {},
  readTaskBudgets: typeof budgets = budgets) {
  return createBenchmarkExperiment({
    user, name: 'reliability', datasetId, caseSelection: { mode: 'all' }, clientId, readTaskBudgets,
    runConfig: { platform: 'opencode', agent: 'build', model: 'provider/model', ...runConfig, reliability },
  })
}

test('the catalog comes from the client registry with two default subtypes per class', async () => {
  const catalog = await loadReliabilityCatalog()
  assert.match(catalog.version, /^sha256:[0-9a-f]{64}$/)
  assert.deepEqual(Object.fromEntries(catalog.classes.map((item: { key: string; defaults: string[] }) => [item.key, item.defaults])),
    { FAULT: ['tool-timeout', 'empty-result'], STRUCT: ['text-envelope', 'line-numbers'] })
})

test('both classes expand to six slots per task, grouped by task with normal first', async () => {
  const imported = await dataset(5)
  const created = await create(imported.id, { classes: ['FAULT', 'STRUCT'] })
  assert.equal(created.caseCount, 30)
  const binding = await prisma.benchmarkExperimentBinding.findUniqueOrThrow({ where: { experimentId: created.id } })
  assert.equal(binding.expectedCaseCount, 30)
  const frozen = JSON.parse(binding.runConfigJson).reliability
  assert.deepEqual(frozen.conditions, { 'tool-timeout': 'FAULT', 'empty-result': 'FAULT', 'text-envelope': 'STRUCT', 'line-numbers': 'STRUCT' })
  assert.deepEqual([frozen.baselineRepeats, frozen.perturbedRepeats, frozen.maxInjections, frozen.perturbTools], [2, 1, 1, ['*']])
  assert.equal(frozen.catalogVersion, (await loadReliabilityCatalog()).version)
  const runs = await prisma.benchmarkCaseRun.findMany({ where: { experimentId: created.id }, orderBy: { ordinal: 'asc' },
    include: { experimentCase: true, datasetCase: true } })
  assert.equal(runs.length, 30)
  assert.deepEqual(runs.slice(0, 6).map((run: { experimentCase: { reliabilityCondition: string; reliabilityRepeat: number } }) =>
    [run.experimentCase.reliabilityCondition, run.experimentCase.reliabilityRepeat]),
    [['normal', 1], ['normal', 2], ['tool-timeout', 1], ['empty-result', 1], ['text-envelope', 1], ['line-numbers', 1]])
  assert.equal(new Set(runs.slice(0, 6).map((run: { datasetCase: { externalCaseId: string } }) => run.datasetCase.externalCaseId)).size, 1)
})

test('one class gives four slots per task', async () => {
  const imported = await dataset(5)
  assert.equal((await create(imported.id, { classes: ['FAULT'] })).caseCount, 20)
})

test('explicit subtypes become frozen dispatch slots and are reused when cloning', async () => {
  const sourcePath = resolveAgentInsightDataPath('reliability-subtype-tasks')
  for (const name of ['task-0', 'task-1']) {
    const taskDir = path.join(sourcePath, name)
    fs.mkdirSync(taskDir, { recursive: true })
    fs.writeFileSync(path.join(taskDir, 'task.toml'), '[agent]\ntimeout_sec = 180\n[verifier]\ntimeout_sec = 30\n')
    fs.writeFileSync(path.join(taskDir, 'instruction.md'), 'Fixture for ' + name)
  }
  const imported = await installBenchmarkDataset({ sourcePath })
  const created = await create(imported.id, { classes: ['FAULT', 'STRUCT'], conditions: ['line-numbers', 'service-error'] })
  assert.equal(created.caseCount, 8)
  const binding = await prisma.benchmarkExperimentBinding.findUniqueOrThrow({ where: { experimentId: created.id } })
  const frozen = JSON.parse(binding.runConfigJson).reliability
  assert.deepEqual(frozen.conditions, { 'service-error': 'FAULT', 'line-numbers': 'STRUCT' })
  const runs = await prisma.benchmarkCaseRun.findMany({
    where: { experimentId: created.id }, orderBy: { ordinal: 'asc' }, include: { experimentCase: true },
  })
  assert.deepEqual(runs.slice(0, 4).map((run: typeof runs[number]) => run.experimentCase.reliabilityCondition),
    ['normal', 'normal', 'service-error', 'line-numbers'])
  const clone = await cloneExperimentFromFrozenConfig({ sourceExperimentId: created.id, user })
  const clonedBinding = await prisma.benchmarkExperimentBinding.findUniqueOrThrow({ where: { experimentId: clone.id } })
  assert.deepEqual(JSON.parse(clonedBinding.runConfigJson).reliability.conditions, frozen.conditions)
})

test('invalid reliability requests are rejected with their codes', async () => {
  const imported = await dataset(1)
  for (const [request, runConfig, code] of [
    [{ classes: [] }, {}, 'RELIABILITY_CLASS_INVALID'],
    [{ classes: ['FAULT', 'FAULT'] }, {}, 'RELIABILITY_CLASS_INVALID'],
    [{ classes: ['PROMPT'] }, {}, 'RELIABILITY_CLASS_INVALID'],
    [{ classes: ['FAULT'], baselineRepeats: 5 }, {}, 'RELIABILITY_CLASS_INVALID'],
    [{ classes: ['FAULT'], conditions: [] }, {}, 'RELIABILITY_CONDITION_INVALID'],
    [{ classes: ['FAULT'], conditions: ['line-numbers'] }, {}, 'RELIABILITY_CONDITION_INVALID'],
    [{ classes: ['FAULT'], conditions: ['unknown'] }, {}, 'RELIABILITY_CONDITION_INVALID'],
    [{ classes: ['FAULT'], conditions: ['tool-timeout', 'tool-timeout'] }, {}, 'RELIABILITY_CONDITION_INVALID'],
    [{ classes: ['FAULT', 'STRUCT'], conditions: ['tool-timeout'] }, {}, 'RELIABILITY_CONDITION_INVALID'],
    [{ classes: ['FAULT'] }, { platform: 'codex', agent: 'codex' }, 'RELIABILITY_AGENT_UNSUPPORTED'],
  ] as const) {
    await assert.rejects(create(imported.id, request, runConfig), (error: { code?: string }) => error.code === code, JSON.stringify(request))
  }
})

test('an experiment without reliability keeps one slot per task and no reliability fields', async () => {
  const imported = await dataset(3)
  const created = await createBenchmarkExperiment({
    user, name: 'plain', datasetId: imported.id, caseSelection: { mode: 'all' }, clientId,
    runConfig: { platform: 'opencode', agent: 'build', model: 'provider/model' },
  })
  assert.equal(created.caseCount, 3)
  const cases = await prisma.experimentCase.findMany({ where: { experimentId: created.id } })
  assert.ok(cases.every((item: { reliabilityCondition: string | null }) => item.reliabilityCondition === null))
  const result = await getBenchmarkExperimentResult({ experimentId: created.id, user, page: 1, pageSize: 20 })
  assert.equal(result.reliability, null)
  await assert.rejects(getBenchmarkExperimentResult({ experimentId: created.id, user, page: 1, pageSize: 20, condition: 'normal' }),
    (error: { code?: string }) => error.code === 'CASE_CONDITION_FILTER_INVALID')
})

test('the platform limit must hold the largest answer and verifier budget plus preparation', async () => {
  const { reliabilityMinimumTimeout } = require('@/lib/benchmark/reliability-catalog')
  assert.equal(reliabilityMinimumTimeout({ a: { agent: 180, verifier: 30 }, b: { agent: 600, verifier: 600 } }), 1320)
  assert.equal(reliabilityMinimumTimeout({ a: { agent: null, verifier: 600 } }), 720)
  const imported = await dataset(2)
  await assert.rejects(create(imported.id, { classes: ['FAULT'] }, { agentTimeoutSeconds: 300 }),
    (error: { code?: string; message?: string }) => error.code === 'RELIABILITY_TIMEOUT_TOO_SHORT' && /至少需要 330 秒/.test(error.message || ''))
  assert.equal((await create(imported.id, { classes: ['FAULT'] }, { agentTimeoutSeconds: 330 })).caseCount, 8)
  const asked: string[][] = []
  await create(imported.id, { classes: ['FAULT'] }, {}, async (version, tasks) => { asked.push([version, ...tasks]); return budgets(version, tasks) })
  assert.deepEqual(asked, [['a'.repeat(64), 'task-0', 'task-1']])
})

test('dispatch asks the client for the slot condition with the frozen perturbation settings', async () => {
  const frozen = { conditions: { 'tool-timeout': 'FAULT' }, perturbTools: ['*'], maxInjections: 1 }
  assert.equal(reliabilityRunRequest(undefined, null), null)
  assert.deepEqual(reliabilityRunRequest(frozen, 'tool-timeout'), { condition: 'tool-timeout', perturbTools: ['*'], maxInjections: 1 })
  assert.deepEqual(reliabilityRunRequest(frozen, 'normal'), { condition: 'normal', perturbTools: ['*'], maxInjections: 1 })
  assert.throws(() => reliabilityRunRequest(undefined, 'normal'), (error: { code?: string }) => error.code === 'RELIABILITY_CONFIG_MISSING')
  assert.throws(() => reliabilityRunRequest(frozen, 'json-order'), (error: { code?: string }) => error.code === 'RELIABILITY_CONFIG_MISSING')
})

test('received evidence is stored on the run and the result lists every slot with reliability metrics', async () => {
  const imported = await dataset(1)
  const created = await create(imported.id, { classes: ['FAULT'] })
  const runs = await prisma.benchmarkCaseRun.findMany({ where: { experimentId: created.id }, orderBy: { ordinal: 'asc' },
    include: { experimentCase: true } })
  const evidenceFor = (condition: string, extra: Record<string, unknown> = {}) => ({
    contract: 'agent-hook/v1', condition, strict: true, decided: condition === 'normal' ? 0 : 1,
    applied: condition === 'normal' ? 0 : 1, modelFeedbackConfirmed: condition === 'normal' ? 0 : 1, providerErrors: 0,
    failedChecks: [], confidence: 0.8, tools: ['shell'], complete: true, agentSeconds: 10, ...extra,
  })
  for (const run of runs) {
    const condition = run.experimentCase.reliabilityCondition
    const evaluationId = `eval_${run.id}`
    await prisma.benchmarkCaseRun.update({ where: { id: run.id }, data: { status: 'submitted' } })
    await prisma.benchmarkEvaluation.create({ data: {
      id: evaluationId, caseRunId: run.id, status: 'running_evaluator', adapterKey: 'harbor', evaluatorKey: 'harbor',
      requestJson: '{}', requestDigest: 'x', callbackBaseUrl: 'http://insight.test', timeoutSeconds: 60,
    } })
    const folder = resolveAgentInsightDataPath(path.join('harbor', 'runs', run.id, 'received', 'submission', 'reliability'))
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'summary.json'), JSON.stringify(evidenceFor(condition)))
    fs.writeFileSync(path.join(folder, 'hooks.jsonl'), '{}\n')
    fs.writeFileSync(path.join(folder, 'reliability-hook-settings.json'), '{}')
    if (condition === 'normal') {
      fs.writeFileSync(path.join(folder, 'opencode-completion.json'), JSON.stringify({
        sessionId: 'ses_normal', outcome: 'succeeded', finish: 'stop', idleAtMs: 1795824005000,
      }))
    }
    const output = path.join(folder, '..', 'agent')
    fs.mkdirSync(output)
    fs.writeFileSync(path.join(output, 'opencode.txt'), '{"type":"step_start"}\n')
    fs.writeFileSync(path.join(output, 'opencode-server.log'), 'level=INFO message="shutdown started"\n')
    fs.writeFileSync(path.join(output, 'other.txt'), 'ignored')
    const evidence = condition === 'empty-result' ? evidenceFor(condition, { applied: 0, strict: false }) : evidenceFor(condition)
    await persistTrialResult(evaluationId, { rewards: { reward: condition === 'tool-timeout' ? 0 : 1 }, reliabilityEvidence: evidence })
  }
  const stored = await prisma.benchmarkCaseRun.findUniqueOrThrow({ where: { id: runs[2].id } })
  assert.equal(JSON.parse(stored.reliabilityEvidenceJson).condition, 'tool-timeout')
  const artifacts = await prisma.benchmarkEvaluationArtifact.findMany({ where: { evaluationId: `eval_${runs[2].id}` } })
  assert.deepEqual(artifacts.filter((item: { kind: string }) => item.kind === 'reliability').map((item: { name: string }) => item.name).sort(),
    ['reliability-hooks.jsonl', 'reliability-summary.json'])
  assert.deepEqual(artifacts.filter((item: { kind: string }) => item.kind === 'agent')
    .map((item: { name: string; mediaType: string }) => [item.name, item.mediaType]).sort(),
  [['agent-opencode-server.log', 'text/plain'], ['agent-opencode.txt', 'text/plain']])

  const result = await getBenchmarkExperimentResult({ experimentId: created.id, user, page: 1, pageSize: 20 })
  assert.equal(result.cases.length, 4)
  assert.deepEqual(result.cases.map((row: { reliability: { condition: string; class: string | null; repeat: number } }) =>
    [row.reliability.condition, row.reliability.class, row.reliability.repeat]),
    [['normal', null, 1], ['normal', null, 2], ['tool-timeout', 'FAULT', 1], ['empty-result', 'FAULT', 1]])
  const summary = result.reliability
  assert.equal(summary.conditions.find((item: { name: string }) => item.name === 'tool-timeout').ratio, 0)
  assert.equal(summary.conditions.find((item: { name: string }) => item.name === 'empty-result').excluded.not_applied, 1)
  assert.equal(summary.robustness.FAULT.value, 0)
  // 鲁棒性只为选中的大类生成指标，未选中的 STRUCT 不出现。
  assert.equal(summary.robustness.STRUCT, undefined)
  assert.equal(summary.consistency.OUTC.value, 1)
  assert.equal(summary.consistency.TRAJ_D.value, 1)
  assert.equal(summary.consistency.TRAJ_S.value, 1)
  const completionReceipt = await prisma.benchmarkEvaluationArtifact.findFirst({ where: {
    evaluationId: `eval_${runs[0].id}`, kind: 'reliability', name: 'reliability-opencode-completion.json',
  } })
  assert.ok(completionReceipt)
  assert.deepEqual(summary.reliability, { value: 0.5, usedDimensions: ['C', 'R'], partial: false })
  assert.equal('predictability' in summary, false)
  assert.equal('confidence' in result.cases[0].reliability!.evidence!, false)
  const fault = await getBenchmarkExperimentResult({ experimentId: created.id, user, page: 1, pageSize: 20, reliabilityClass: 'FAULT' })
  assert.equal(fault.cases.length, 2)
  const normal = await getBenchmarkExperimentResult({ experimentId: created.id, user, page: 1, pageSize: 20, condition: 'normal' })
  assert.equal(normal.cases.length, 2)
  await assert.rejects(getBenchmarkExperimentResult({ experimentId: created.id, user, page: 1, pageSize: 20, condition: 'json-order' }),
    (error: { code?: string }) => error.code === 'CASE_CONDITION_FILTER_INVALID')
})

test('verified answer timeouts contribute to trajectory consistency using archived tool records', async () => {
  const imported = await dataset(4)
  const created = await create(imported.id, { classes: ['FAULT'] })
  const runs = await prisma.benchmarkCaseRun.findMany({
    where: { experimentId: created.id, experimentCase: { reliabilityCondition: 'normal' } },
    include: { experimentCase: true, datasetCase: true },
  })
  const archivedTimeouts: string[] = []
  const expectedTimeout: Record<string, boolean | undefined> = {
    'task-0': true, 'task-1': true, 'task-2': false, 'task-3': undefined,
  }
  for (const run of runs) {
    const task = run.datasetCase.externalCaseId
    const repeat = run.experimentCase.reliabilityRepeat
    const stopped = repeat === 2
    const evaluationId = `eval_${run.id}`
    await prisma.benchmarkEvaluation.create({ data: {
      id: evaluationId, caseRunId: run.id, status: 'running_evaluator', adapterKey: 'harbor', evaluatorKey: 'harbor',
      requestJson: '{}', requestDigest: 'x', callbackBaseUrl: 'http://insight.test', timeoutSeconds: 60,
    } })
    if (stopped) {
      const archive = resolveAgentInsightDataPath('harbor', 'runs', run.id, 'received', 'submission')
      const logFolder = path.join(archive, 'reliability')
      fs.mkdirSync(logFolder, { recursive: true })
      fs.writeFileSync(path.join(archive, 'result.json'), JSON.stringify({
        trial_name: run.id,
        exception_info: { exception_type: task === 'task-1' ? 'AgentTimeoutError' : 'NonZeroAgentExitCodeError' },
      }))
      const hook = { contract: 'agent-hook/v1', run_id: run.id }
      const events = [
        { ...hook, hook: 'bridge.ready', payload: { pid: 180 } },
        { ...hook, hook: 'watchdog.stopped', payload: { pid: 180, stopped: [task === 'task-2' ? 181 : 180] } },
      ]
      fs.writeFileSync(path.join(logFolder, 'hooks.jsonl'), events.map(event => JSON.stringify(event)).join('\n'))
    }
    const tools = stopped ? ['read'] : ['shell']
    const reliabilityEvidence = {
      contract: 'agent-hook/v1', condition: 'normal', strict: true, decided: 0, applied: 0,
      modelFeedbackConfirmed: 0, providerErrors: 0, failedChecks: [], complete: !stopped, agentSeconds: 10,
      tools: stopped && task === 'task-3' ? null : tools,
    }
    await persistTrialResult(evaluationId, { rewards: { reward: stopped ? 0 : 1 }, reliabilityEvidence })
    if (stopped) {
      const stored = await prisma.benchmarkCaseRun.findUniqueOrThrow({ where: { id: run.id } })
      const evidence = JSON.parse(stored.reliabilityEvidenceJson)
      assert.equal(evidence.answerTimedOut, expectedTimeout[task])
      // Cover the historical fallback and the stored outcome in the same report.
      if (task === 'task-0') {
        await prisma.benchmarkCaseRun.update({
          where: { id: run.id }, data: { reliabilityEvidenceJson: JSON.stringify(reliabilityEvidence) },
        })
        archivedTimeouts.push(run.id)
      }
    }
  }

  assert.equal(archivedTimeouts.length, 1)
  const result = await getBenchmarkExperimentResult({ experimentId: created.id, user, page: 1, pageSize: 20 })
  const historical = result.cases.find((item: { execution: { runId: string } }) => item.execution.runId === archivedTimeouts[0])
  assert.equal(historical?.reliability?.evidence?.answerTimedOut, true)
  assert.equal(historical?.reliability?.evidence?.complete, false)
  assert.equal(historical?.score, 0)
  assert.deepEqual(result.reliability?.consistency.TRAJ_D, { value: 0, observed: 2, required: 4, reason: null })
  assert.deepEqual(result.reliability?.consistency.TRAJ_S, { value: 0, observed: 2, required: 4, reason: null })
  assert.equal(result.reliability?.consistency.OUTC.observed, 4)
})

test('the environment context carries the catalog version and rejects anything else', () => {
  const { validateContext } = require('../packages/benchmark-protocol/environment.cjs')
  const context = {
    protocol: 'execution-environment/v1', clientId, platform: 'opencode', agent: 'build', model: 'provider/model',
    dataset: { id: 'd', adapterKey: 'harbor', revision: 'r', caseIds: ['c'], faultTypes: [] },
    experiment: { mode: 'generate', timeoutSeconds: 60, concurrency: 1, reliability: { catalogVersion: 'sha256:abc' } },
  }
  assert.equal(validateContext(context).experiment.reliability.catalogVersion, 'sha256:abc')
  for (const reliability of [{}, { catalogVersion: '' }, { catalogVersion: 'x', classes: ['FAULT'] }]) {
    assert.throws(() => validateContext({ ...context, experiment: { ...context.experiment, reliability } }),
      (error: { code?: string }) => error.code === 'ENVIRONMENT_CONTEXT_INVALID')
  }
})
