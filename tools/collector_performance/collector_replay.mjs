// Each variant builds the same in-memory fixture. Only full loads the target collector.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const {
  BENCH_FRAMEWORK: framework, BENCH_VARIANT: variant, BENCH_RUNTIME: root,
  BENCH_ID: sessionId, BENCH_READS: reads, AGENT_INSIGHT_HOME: home,
  AGENT_INSIGHT_OTLP_TRACES_URL: endpoint, AGENT_INSIGHT_CAPTURE_TOKEN: apiKey,
} = process.env
const load = (name) => import(pathToFileURL(join(root, name)).href)
const prompts = Number(reads)
  ? Array.from({length: Number(reads)}, (_, i) => readFileSync('module_' + i + '.py', 'utf8'))
  : ['Inspect the fixture']
const turns = prompts.map((input, i) => ({ input, output: sessionId, time: Date.now() + i, i }))

async function qoder() {
  const { collectQoderHook, flushQoderProduct } = await load('qoder_trace_collector.mjs')
  for (const { input, output } of turns) {
    const opts = { disableUploadKick: true, productHint: 'cli' }
    const base = {session_id: sessionId, qoder_product: 'cli', cwd: process.cwd()}
    await collectQoderHook({...base, hook_event_name:'UserPromptSubmit', prompt:input}, opts)
    await collectQoderHook({...base, hook_event_name:'Stop', last_assistant_message:output}, opts)
  }
  await flushQoderProduct({product:'cli'})
}

async function harness() {
  const { registerLiveExporter } = await load('index.js')
  let emit, close
  const context = {
    logger: { warn() {} },
    on(name, handler) { if (name === 'session/event') emit = handler },
    effect(fn) { close = fn() },
  }
  registerLiveExporter(context, {contextSource: async () => ({})})
  for (const { input, output, time, i } of turns) {
    emit({id:sessionId}, {type:'user/message', seq:i*2+1, time, data:{content:input}})
    emit({id:sessionId}, {type:'assistant/message', seq:i*2+2, time, data:{turn:i+1, step:1, content:output}})
  }
  await close()
}

async function workbuddy() {
  const { WorkBuddyCollector } = await load('windows/collector.mjs')
  const {default:{mapWorkBuddyTrace}} = await load('windows/mapper.cjs')
  const collector = new WorkBuddyCollector({stateDir:home, endpoint, apiKey})
  for (const { input, output, time, i } of turns) {
    const trace = {traceId:sessionId+'-'+i, startedAt:new Date(time).toISOString(), endedAt:new Date(time+1).toISOString()}
    const spans = [{id:'gen'+i, type:'generation', name:'fixture', toolOutput:output, startedAt:trace.startedAt, endedAt:trace.endedAt}]
    for (const event of mapWorkBuddyTrace({trace, spans}, {sessionId,userPrompt:input})) {
      await collector.writer.append(event)
    }
  }
  await collector.writer.flush()
  await collector.uploader.flushOnce()
}

async function trae() {
  const {UploadEngine} = await load('src/uploader/upload-engine.ts')
  const events = turns.flatMap(({input,output,time}) => [
    {kind:'agent.prompt',sessionID:sessionId,t:new Date(time).toISOString(),payload:{text:input}},
    {kind:'agent.response',sessionID:sessionId,t:new Date(time+1).toISOString(),payload:{text:output}},
  ])
  const reader = {
    getSpoolDir: () => home,
    async *batches() {
      yield {rootId:sessionId, sessions:new Map([[sessionId, {events,subSessions:[],modelSequence:[]}]])}
    },
  }
  const engine = new UploadEngine(reader, () => {}, () => ({
    endpoint, apiKey, spoolDir:home, enabled:true, maxRetries:1, requestTimeoutMs:8000,
  }))
  await engine.uploadAll()
}

if (variant === 'full') await ({qoder, 'deepseek-harness':harness, workbuddy, trae})[framework]()
console.log(turns.at(-1).output)
