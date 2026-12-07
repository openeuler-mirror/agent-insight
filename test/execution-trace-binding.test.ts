/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { benchmarkCallbackRpc, benchmarkCoreRpc } from '@/lib/benchmark/core-store'
import { createBenchmarkExperiment } from '@/lib/benchmark/experiment-service'
import { resumeCoreBenchmarkIntents } from '@/lib/benchmark/core-runtime'
import { benchmarkExecutionProgress } from '@/lib/benchmark/execution-progress'
import { acceptCaseProgress, type CaseExecutionProgress } from '@/lib/engine/experiment/execution-progress'
import { applyCommandStatus, createCommand, getCommand } from '@/lib/reliability/command-bus'
import { requireCoreExperimentContext, withCoreExperiments } from '@/lib/storage-core/experiments'
import type { ExperimentWorkHandle } from '@/lib/storage-core/experiment-worker'
import { prisma } from '@/lib/storage/prisma'
import { startIsolatedControlCore } from './helpers/isolated-control-core'

const user = 'trace-binding-owner'
const clientId = 'trace-binding-client'
const origin = 'http://localhost:3000'
const datasetId = 'trace-binding-dataset'
const datasetVersion = 'a'.repeat(64)
const reference = {taskId:'trace-binding', datasetVersion}
const hasStatus = (status: number) => (error: unknown) => (error as {status?:number}).status === status
const commandError = (code: string) => (error: unknown) => (error as {code?:string}).code === code
let core: Awaited<ReturnType<typeof startIsolatedControlCore>>

test.before(async () => {
  core = await startIsolatedControlCore([user])
  await asOwner(async () => {
    await prisma.reliabilityClient.create({data:{
      user, clientId, name:'Fixture client', status:'online', serviceHealth:'healthy', lastSeenAt:new Date(),
      capabilitiesJson:JSON.stringify({actions:['RUN_EXPERIMENT_CASE','RUN_BENCHMARK_CASE'], platforms:[{id:'harbor',agents:['oracle']}]}),
    }})
    await benchmarkCoreRpc('dataset_import',{
      dataset_id:datasetId, adapter_key:'harbor', source:{datasetVersion}, operation_key:'trace-bindings-dataset',
      public_dataset:{id:'trace-binding-public', name:'Trace binding fixture', datasetKind:'benchmark', description:'', fields:[], tags:[],
        cases:[{id:'dc', input:'public instructions', expectedOutput:'', trajectory:'', evaluationFocus:'', tags:[], values:{}}]},
      cases:[{id:'dc', ordinal:0, externalCaseId:'trace-binding', publicPayload:reference, privatePayload:{},
        rawCase:{...reference, input:'public instructions'}}],
    })
  })
})
test.after(async () => { await core?.dispose() })

const asOwner = <T>(run: () => Promise<T>) => withCoreExperiments(core.request(user),run)
const rpc = (action: string, payload: Record<string,unknown>) => requireCoreExperimentContext().rpc(action,payload)
const key = () => 'trace-test:'+randomUUID()

async function ordinary(platform = 'opencode') {
  const experimentId = randomUUID()
  const caseId = randomUUID()
  await rpc('create',{experiment:{id:experimentId, name:'Trace fixture', evaluatorIdsJson:'["judge"]', cases:[{id:caseId, input:'question'}]}, operation_key:key()})
  const start = (attempt?: string) => rpc('execute_start',{
    experiment_id:experimentId, case_ids:[caseId], execution_request:{workerId:clientId,platform,agent:'agent'},
    frozen_evaluators:{judge:{card:{id:'judge'}}}, ...(attempt ? {force_new_trace:true,retry_from_attempt_id:attempt} : {}), operation_key:key(),
  }) as Promise<{run_id:string}>
  const claim = async (attempt?: string) => {
    const {run_id} = await start(attempt)
    const handle = await rpc('claim',{experiment_id:experimentId,run_id,case_id:caseId,phase:'execute',worker_id:'trace-worker'}) as ExperimentWorkHandle | null
    assert.ok(handle)
    return handle
  }
  const read = async () => (await rpc('read',{experiment_id:experimentId}) as {experiment:{cases:Array<{
    taskId:string|null; executionId:string|null; coreExecution:{observedTraceId:string|null};
    executionSnapshot:{progress:CaseExecutionProgress};
  }>}}).experiment.cases[0]
  return {claim,read}
}

const checkpoint = (work: ExperimentWorkHandle, status: string, facts: Record<string,unknown>) => rpc('checkpoint',{
  ...work, expected_revision:work.checkpoint_revision, checkpoint:{status,stage:status,...facts}, operation_key:key(),
}) as Promise<ExperimentWorkHandle>

const fail = (work: ExperimentWorkHandle, code: string, retryable = false) => rpc('execute_fail',{
  ...work,error:{code,message:'fixture failure'},cleanup_confirmed:true,retryable,operation_key:key(),
})

const receipt = (commandId: string, traceId: string) => applyCommandStatus({commandId,clientId,status:'RUNNING',result:{state:'TRACE_STARTED',traceId}})
async function ordinaryCommand(ttlMs?: number) {
  return (await createCommand({user,clientId,action:'RUN_EXPERIMENT_CASE',ttlMs,payload:{input:'question'}})).commandId
}

test('Core command receipts retain an early Trace across duplicate and terminal receipts', () => asOwner(async () => {
  const commandId = await ordinaryCommand()
  await Promise.all([receipt(commandId,'ordinary-fixed'),receipt(commandId,'ordinary-fixed')])
  await assert.rejects(receipt(commandId,'ordinary-conflict'),commandError('TRACE_ID_CONFLICT'))
  await applyCommandStatus({commandId,clientId,status:'SUCCEEDED',result:{state:'AGENT_EXITED',exitCode:0}})
  assert.equal((await receipt(commandId,'ordinary-late')).applied,false)
  const command = await getCommand(commandId)
  assert.equal(command?.status,'SUCCEEDED')
  assert.equal(JSON.parse(command?.resultJson || '{}').traceId,'ordinary-fixed')
}))

test('Core execution projects a running attempt and then waits for the observed Trace without attaching an unindexed result', () => asOwner(async () => {
  const f = await ordinary()
  const command_id = await ordinaryCommand()
  let handle = await f.claim()
  handle = await checkpoint(handle,'running',{command_id})
  assert.equal((await f.read()).executionSnapshot.progress.stage,1)
  assert.equal((await f.read()).executionSnapshot.progress.status,'running')
  await receipt(command_id,'ordinary-observed')
  await applyCommandStatus({commandId:command_id,clientId,status:'SUCCEEDED',result:{state:'AGENT_EXITED',exitCode:0}})
  await checkpoint(handle,'waiting_trace',{command_id,observed_trace_id:'ordinary-observed'})
  const item = await f.read()
  assert.equal(item.coreExecution.observedTraceId,'ordinary-observed')
  assert.equal(item.taskId,null)
  assert.equal(item.executionId,null)
  assert.equal(item.executionSnapshot.progress.stage,2)
  assert.equal(item.executionSnapshot.progress.label,'等待 Trace 入库')
}))

test('Agent failure remains at the execution phase and a new attempt owns its own Trace state', () => asOwner(async () => {
  for (const platform of ['opencode','xiaoo','pi-agent','mcts']) {
    const f = await ordinary(platform)
    let handle = await f.claim()
    const command_id = await ordinaryCommand()
    handle = await checkpoint(handle,'running',{command_id})
    const before = (await f.read()).executionSnapshot.progress
    const traceId = randomUUID()
    await receipt(command_id,traceId)
    await applyCommandStatus({commandId:command_id,clientId,status:'FAILED',error:{code:'MODEL_ERROR'},result:{state:'AGENT_EXITED',exitCode:1}})
    await fail(handle,'MODEL_ERROR')
    const failed = (await f.read()).executionSnapshot.progress
    assert.equal(failed.stage,1,platform)
    assert.equal(failed.status,'failed')
    assert.equal(failed.error,'fixture failure')
    assert.equal(acceptCaseProgress(before,failed),failed)
    assert.equal(acceptCaseProgress(failed,before),failed)
    assert.equal(JSON.parse((await getCommand(command_id))?.resultJson || '{}').traceId,traceId)
    const next = await f.claim(handle.attempt_id)
    assert.notEqual(next.attempt_id,handle.attempt_id)
    const current = await f.read()
    assert.equal(current.executionSnapshot.progress.identity,next.attempt_id)
    assert.equal(current.coreExecution.observedTraceId,null)
    assert.equal(current.taskId,null)
    assert.equal(current.executionId,null)
    await assert.rejects(checkpoint(handle,'waiting_trace',{command_id,observed_trace_id:traceId}),hasStatus(409))
    assert.equal((await f.read()).executionSnapshot.progress.identity,next.attempt_id)
  }
}))

test('Core keeps Trace ingest failures and retry waits in their respective phases', () => asOwner(async () => {
  const awaiting = await ordinary()
  const waitingWork = await checkpoint(await awaiting.claim(),'waiting_trace',{command_id:'waiting-command',observed_trace_id:'late-trace'})
  await fail(waitingWork,'TRACE_INGEST_TIMEOUT')
  let progress = (await awaiting.read()).executionSnapshot.progress
  assert.equal(progress.stage,2)
  assert.equal(progress.status,'failed')

  const retrying = await ordinary()
  const retryWork = await checkpoint(await retrying.claim(),'running',{command_id:'retry-command'})
  await fail(retryWork,'CLIENT_EXECUTION_FAILED',true)
  progress = (await retrying.read()).executionSnapshot.progress
  assert.equal(progress.stage,1)
  assert.equal(progress.status,'retry_wait')
}))

test('Cancelling an ordinary execution keeps its Agent phase and fences late checkpoints', () => asOwner(async () => {
  const f = await ordinary()
  const initial = await f.claim()
  const running = await checkpoint(initial,'running',{command_id:await ordinaryCommand()})
  await rpc('cancel',{experiment_id:running.experiment_id,operation_key:key()})
  const {progress} = (await f.read()).executionSnapshot
  assert.equal(progress.stage,1)
  assert.equal(progress.status,'cancelled')
  await assert.rejects(checkpoint(running,'waiting_trace',{observed_trace_id:'cancelled-trace'}),hasStatus(409))
  assert.equal((await f.read()).taskId,null)
}))

test('An expired Core command cannot be revived by a late Trace receipt', () => asOwner(async () => {
  const commandId = await ordinaryCommand(-1000)
  await assert.rejects(receipt(commandId,'expired-root'),commandError('COMMAND_EXPIRED'))
  assert.equal((await receipt(commandId,'expired-root')).applied,false)
  const command = await getCommand(commandId)
  assert.equal(command?.status,'EXPIRED')
  assert.equal(command?.resultJson,null)
}))

const failedExecution = {
  kind:'execution', status:'failed', artifacts:[], runFacts:{}, cleanup:{status:'succeeded'},
  error:{code:'MODEL_ERROR',message:'model unavailable'},
}
interface BenchmarkRun {
  id:string; status:string; runFactsJson:string; progressJson:string; finishedAt:string|null;
  failureCode:string|null;failureMessage:string|null;
}
async function benchmark() {
  const experiment = await createBenchmarkExperiment({
    user,name:'Benchmark Trace fixture',datasetId,clientId,caseSelection:{mode:'all'},
    runConfig:{platform:'harbor',agent:'oracle',model:'fixture/model'},
    frozenCustomEvaluators:{schemaVersion:1,cards:{}},
  })
  const exp = {experiment_id:experiment.id}
  const initial = await benchmarkCoreRpc<{runId:string}>('start',{
    ...exp, public_callback_origin:origin, executor_callback_origin:origin, operation_key:key(),
  })
  const seal = async (runId:string) => {
    const work = await benchmarkCoreRpc<{case_id:string}>('claim',{job_id:runId,worker_id:'benchmark-worker'})
    assert.ok(work)
    await benchmarkCoreRpc('checkpoint',{...work,operation_key:key(),request:{
      runId,requestDigest:'sha256:'+'c'.repeat(64),clientId,timeoutSeconds:1800,
      callbackBaseUrl:origin+'/api/benchmark/v1/runs/'+runId,
      task:{submission:{requiredArtifacts:[{name:'answer.zip',mediaType:'application/zip',maxBytes:32*1024*1024}]}},
    }})
    const dispatch = await benchmarkCoreRpc<{request:{callbackHeaders:{'x-agent-insight-callback-token':string}}}>('load_dispatch',work)
    const capability = dispatch.request.callbackHeaders['x-agent-insight-callback-token']
    const callback = (action:string,body:Record<string,unknown>,device=clientId) =>
      benchmarkCallbackRpc({capability,verifiedDeviceClientId:device},action,{job_id:runId,...body})
    return {
      id:runId,caseId:work.case_id,
      progress(stage:string, traceId?:string, occurredAt = new Date().toISOString(), device?:string) {
        return callback('progress',{progress:{kind:'execution',stage,occurredAt,progress:traceId ? {traceId} : {}}},device)
      },
      fail: (completion = failedExecution) => callback('execution_complete',{completion}),
    }
  }
  const read = async () => (await benchmarkCoreRpc<{snapshots:Array<{benchmark_runs:BenchmarkRun[]}>}>('read_view',exp)).snapshots[0].benchmark_runs
  return {
    run:await seal(initial.runId), read,
    async retry(caseId:string) {
      await resumeCoreBenchmarkIntents()
      const scope = {...exp,case_id:caseId}
      const prepared=await benchmarkCoreRpc<Record<string,unknown>>('prepare_case_retry',scope)
      const {runId}=await benchmarkCoreRpc<{runId:string}>('retry_case',{...scope,...prepared,operation_key:key()})
      return seal(runId)
    },
  }
}
const runTrace = (run: BenchmarkRun) => JSON.parse(run.runFactsJson).traceId
const runProgress = (run: BenchmarkRun) => JSON.parse(run.progressJson)

test('Benchmark progress binds a Trace from an older phase without moving the stage or timestamp backwards', () => asOwner(async () => {
  const {run,read} = await benchmark()
  const later = '2026-01-02T00:00:00Z'
  await run.progress('collecting',undefined,later)
  await run.progress('agent_running','benchmark-live','2026-01-01T00:00:00Z')
  await run.progress('preparing',undefined,later)
  const [stored] = await read()
  assert.equal(stored.status,'collecting')
  assert.equal(runProgress(stored).occurredAt,later)
  assert.equal(runProgress(stored).progress.traceId,'benchmark-live')
  assert.equal(runTrace(stored),'benchmark-live')
  await assert.rejects(run.progress('cleaning','benchmark-conflict'),hasStatus(409))
  assert.equal((await read())[0].status,'collecting')
}))

test('Concurrent Benchmark updates retain one Trace and completed failures remain in the Agent phase', () => asOwner(async () => {
  const {run,read} = await benchmark()
  const timestamp = '2026-01-01T00:00:00Z'
  const contenders = ['benchmark-a','benchmark-b']
  const results = await Promise.allSettled(contenders.map(trace => run.progress('agent_running',trace,timestamp)))
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1)
  assert.equal(results.filter(result=>result.status==='rejected'&&hasStatus(409)(result.reason)).length,1)
  const trace = runTrace((await read())[0])
  assert.ok(contenders.includes(trace))
  const concurrent = await Promise.allSettled([run.progress('agent_running',trace,timestamp),run.fail()])
  assert.equal(concurrent[1].status,'fulfilled')
  if (concurrent[0].status==='rejected') assert.ok(hasStatus(409)(concurrent[0].reason))
  await run.fail()
  const [stored] = await read()
  assert.equal(stored.status,'execution_failed')
  assert.equal(runTrace(stored),trace)
  const projected = benchmarkExecutionProgress({runStatus:stored.status,progressStage:runProgress(stored).stage,
    evaluationStatus:null,failure:{code:stored.failureCode!,message:stored.failureMessage}},Date.now())
  assert.equal(projected.steps[2].state,'failed')
  assert.equal(projected.steps[3].state,'unreached')
  assert.equal(projected.failureMessage,'model unavailable')
}))

test('Benchmark rejects a different device and a late Trace does not change a terminal outcome', () => asOwner(async () => {
  const {run,read} = await benchmark()
  await assert.rejects(run.progress('agent_running','foreign',undefined,'another-device'),hasStatus(403))
  await run.progress('collecting')
  await run.fail()
  const [finished] = await read()
  await run.progress('agent_running','late-root')
  const [current] = await read()
  assert.equal(current.status,'execution_failed')
  assert.equal(current.finishedAt,finished.finishedAt)
  assert.equal(runProgress(current).stage,'collecting')
  assert.equal(runTrace(current),'late-root')
  await assert.rejects(run.progress('agent_running','different-root'),hasStatus(409))
}))

test('Benchmark retries keep the old Trace but cannot bind it to the new run', () => asOwner(async () => {
  const f = await benchmark()
  await f.run.progress('agent_running','old-root')
  await f.run.fail()
  const next = await f.retry(f.run.caseId)
  await assert.rejects(f.run.fail(),hasStatus(409))
  await assert.rejects(f.run.progress('agent_running','old-root'),hasStatus(409))
  const before = await f.read()
  assert.equal(runTrace(before.find(run=>run.id===next.id)!),undefined)
  await assert.rejects(next.progress('agent_running','old-root'),hasStatus(409))
  await next.progress('agent_running','new-root')
  const after = await f.read()
  assert.equal(runTrace(after.find(run=>run.id===f.run.id)!),'old-root')
  assert.equal(runTrace(after.find(run=>run.id===next.id)!),'new-root')
}))
