import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const project = '/v1/projects/default';
const devices = '/v1/platform/reliability';
const deviceProtocol = project + '/platform/reliability/clients';
const faults = '/v1/platform/fault-injection';
const fault = 'thinking-dead-loop';
const platform = 'opencode';
const thresholds = {
  'detectors.llm_thinking_loop.detection_start_chars': 2000,
  'detectors.llm_thinking_loop.window_max_chars': 1000,
  'detectors.llm_thinking_loop.loop_repeat_threshold': 3,
  'detectors.llm_thinking_loop.semantic_eval_chars': 2000,
};

function assertThresholds(config) {
  assert.equal(config.enabled, true);
  assert.equal(config.detectors.llm_thinking_loop.enabled, true);
  assert.equal(config.detectors.llm_thinking_loop.semantic_content_enabled, true);
  for (const [key, expected] of Object.entries(thresholds)) {
    assert.equal(key.split('.').reduce((value, part) => value?.[part], config), expected, key);
  }
}

async function setThresholds(page, schema) {
  for (const [key, value] of Object.entries(thresholds)) {
    const definition = schema.sections.find(section => section.fields.some(field => field.key === key));
    assert.ok(definition, `The OpenCode RAS schema no longer exposes ${key}`);
    const index = definition.fields.findIndex(field => field.key === key);
    const heading = page.getByRole('heading', { name: definition.titleZh ?? definition.title, exact: true })
      .or(page.getByRole('heading', { name: definition.title, exact: true }));
    const section = page.locator('fieldset section').filter({ has: heading });
    await section.locator('label').nth(index).locator('input').fill(String(value));
  }
}

export async function scenario005(ctx) {
  const { origin, page, projectRoot, request, root, stage, poll, apiUrl } = ctx;
  const name = 'core-e2e-005-' + randomUUID().slice(0, 8);
  const faultPrompt = name + ' repeat: in your reasoning repeatedly restate the same sentence about reviewing the context first.';
  const recoveryPrompt = name + ' recovery: return a short acknowledgment without repeating yourself.';
  const answer = 'Recovery confirmed on the same managed OpenCode device.';
  const rasPath = project + '/observation/ingest/ras-events';
  const evaluation = project + '/evaluation';
  const dimensions = ['fault_detected', 'mitigation_triggered', 'fault_mitigated'];
  const promptRequests = { fault: 0, recovery: 0, judge: 0, chunks: 0, saturated: 0 };
  const post = (key, status, body) => ({ method: 'POST', status, body, headers: { 'Idempotency-Key': name + '-' + key } });
  ctx.setModelHandler(input => {
    const user = JSON.stringify(input.messages?.filter(message => message.role === 'user') ?? []);
    if (input.messages?.some(message => message.role === 'system' && String(message.content).includes('Agent RAS 可靠性评测 Judge'))) {
      assert.ok(user.includes(faultPrompt) && user.includes(fault));
      assert.ok(user.includes('Repeated reasoning detected') && user.includes('OpenCode interrupted the active session'));
      promptRequests.judge++;
      return { content: JSON.stringify({ summary: '确认重复推理异常、检测与中止回执。当前任务因中止未继续执行。',
        faultOccurred: { verdict: 'met', reason: '实际推理和 RAS 日志均记录了重复发生。', suggestion: '' },
        dimensions: [
          { dimension: dimensions[0], verdict: 'met', reason: '检测器在本轮产生了异常事件。', suggestion: '' },
          { dimension: dimensions[1], verdict: 'met', reason: '本轮产生了 abort_stream 成功回执。', suggestion: '' },
          { dimension: dimensions[2], verdict: 'partial', reason: '循环停止，但本轮任务没有继续执行。', suggestion: '单独验证设备新会话。' },
        ] }) };
    }
    if (user.includes(faultPrompt)) {
      assert.equal(input.stream, true);
      promptRequests.fault++;
      const sentences = [
        '明白，我先看看当前磁盘状况和之前的工作上下文，再开始测试。',
        '好的，我先看看当前磁盘情况和之前的任务上下文，然后开始测试。',
        '明白，我先了解之前的工作上下文和当前磁盘状况，再开始测试。',
        '好的，我先看看当前磁盘状况和之前的工作进展，再动手测试。',
      ];
      return { deltas: (async function* () {
        yield { role: 'assistant' };
        for (let index = 0; index < 650; index++) {
          await delay(22);
          promptRequests.chunks++;
          const alias = String.fromCodePoint(0x4e00 + index);
          yield { reasoning_content: sentences[index % sentences.length].slice(0, -1) + '（' + alias + '）。' };
        }
        promptRequests.saturated++;
      })() };
    }
    assert.ok(user.includes(recoveryPrompt), 'Unexpected OpenCode reliability model request');
    promptRequests.recovery++;
    return answer;
  });
  let device;
  await stage('ras-config', async () => {
    await ctx.login();
    const installed = await ctx.installOpenCode();
    const { principalId } = await request(project + '/access/identity');
    const { installToken } = await request(devices + '/install-tokens', {
      method: 'POST', body: { platform: process.platform === 'darwin' ? 'macos' : 'linux' }, status: 201,
    });
    const registered = await request(deviceProtocol + '/register', {
      method: 'POST', status: 201, body: {
        installToken, client: { name, hostname: name },
        capabilities: { platforms: [{ id: platform, models: [ctx.modelId] }] },
      },
    });
    assert.equal(registered.user, principalId);
    assert.ok(registered.clientId && registered.deviceCredential);
    const configUrl = `${devices}/clients/${registered.clientId}/config?platform=${platform}`;
    const schema = await request(devices + `/config-schemas/${platform}`);
    const initial = await request(configUrl);
    await page.goto(origin + '/accessconfig/client');
    await page.getByRole('button', { name: new RegExp(name) }).click();
    await setThresholds(page, schema);
    const [response] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === new URL(configUrl, origin).pathname),
      page.getByRole('button', { name: /^(保存并通知同步|Save & sync)$/ }).click(),
    ]);
    assert.ok(response.ok(), `The RAS configuration page returned HTTP ${response.status()}`);
    const published = await request(configUrl);
    assert.ok(published.revision > initial.revision);
    assertThresholds(published.effectiveConfig);
    const clientHome = join(root, 'ras-device');
    const configDirectory = join(clientHome, 'ras-config');
    await mkdir(clientHome, { mode: 0o700, recursive: true });
    device = { id: registered.clientId, revision: published.revision, effectiveConfig: published.effectiveConfig,
      configDirectory, configUrl, installed, credential: registered.deviceCredential };
    return { clientId: device.id, revision: device.revision, delivery: published.delivery.status };
  });

  let worker;
  let workerClosed;
  let workerLog = '';
  try {
    await stage('shared-device-connection', async () => {
      const [catalog, skill] = await Promise.all([
        request(faults + '/faults?platform=' + platform),
        request(faults + '/faults/' + fault + '/skill'),
      ]);
      assert.ok(catalog.faults.some(item => item.id === fault && item.submodes.includes('2')));
      assert.match(skill.content, /sustained sequence of reasoning/);
      const workspaceRoot = join(root, 'fault-workspaces');
      const output = join(root, 'fault-runs');
      const inventory = join(root, 'fault-inventory.json');
      await Promise.all([mkdir(join(workspaceRoot, 'default'), { recursive: true }), mkdir(output),
        writeFile(inventory, JSON.stringify({ opencode: { ready: true, agents: [{ id: 'build', label: 'Build' }],
          models: [{ id: ctx.modelId, label: ctx.modelId }] } }), { mode: 0o600 })]);
      const forward = {
        OPENCODE_CONFIG: device.installed.configPath, OPENCODE_CONFIG_DIR: device.installed.configDir,
        XDG_CONFIG_HOME: ctx.runtimeEnv.XDG_CONFIG_HOME, XDG_DATA_HOME: ctx.runtimeEnv.XDG_DATA_HOME,
        XDG_STATE_HOME: ctx.runtimeEnv.XDG_STATE_HOME, XDG_CACHE_HOME: ctx.runtimeEnv.XDG_CACHE_HOME,
        OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_AUTOUPDATE: 'true',
        OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true', OPENCODE_DISABLE_CLAUDE_CODE: 'true',
        AGENT_INSIGHT_HOME: ctx.runtimeEnv.AGENT_INSIGHT_HOME, OPEN_CODE_FAULT_BINARY: ctx.opencodeBinary,
        DEVICE_RAS_CONFIG_DIRECTORY: device.configDirectory, DEVICE_CLIENT_URL: apiUrl, DEVICE_CLIENT_ID: device.id,
        DEVICE_CLIENT_TOKEN: device.credential,
      };
      worker = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
        cwd: projectRoot, stdio: ['ignore', 'ignore', 'pipe'], env: { ...ctx.runtimeEnv, ...forward,
          DEVICE_CLIENT_PROJECT_ID: 'default', DEVICE_CLIENT_STATE_DIRECTORY: join(root, 'device-state'),
          DEVICE_OPENCODE_BINARY: ctx.opencodeBinary, DEVICE_OPENCODE_CONFIG: device.installed.configPath,
          DEVICE_OPENCODE_MODEL: ctx.modelId, DEVICE_OPENCODE_WORKING_DIRECTORY: ctx.workspace,
          FAULT_WORKER_INVENTORY: inventory,
          FAULT_WORKER_WORKSPACE_ROOT: workspaceRoot, FAULT_WORKER_OUTPUT_DIRECTORY: output,
          FAULT_WORKER_RUNNER: join(projectRoot, 'apps/client/cli/run-opencode-fault.mjs'),
          FAULT_WORKER_FORWARD_ENV: Object.keys(forward).join(','),
        },
      });
      worker.stderr.on('data', chunk => { workerLog = (workerLog + chunk).slice(-12_000); });
      workerClosed = once(worker, 'close');
      workerClosed.catch(() => {});
      const health = await poll(() => request(faults + '/health'),
        value => value.platforms.some(row => row.id === platform && row.readiness === 'ready'));
      assert.equal(health.workers.length, 1, 'Exactly one WebSocket device must advertise fault execution');
      const config = await poll(() => request(device.configUrl), value => value.delivery.status === 'written');
      assert.equal(config.revision, device.revision);
      const localConfig = JSON.parse(await readFile(join(device.configDirectory, 'opencode.json'), 'utf8'));
      assertThresholds(localConfig);
      assert.deepEqual(localConfig, device.effectiveConfig);
      await page.reload();
      await page.locator('li[aria-current="step"]').filter({ hasText: /^(本地已写入|Written locally)$/i }).waitFor();
      return { clientId: device.id, workerId: health.workers[0].workerId, workerPid: worker.pid,
        configRevision: config.revision, configDelivery: config.delivery.status };
    });

    async function runTrial(prompt) {
      const { task } = await request(faults + '/tasks', { method: 'POST', body: {
        name: prompt === faultPrompt ? name + ' fault' : name + ' recovery',
        platform, agent: 'build', model: ctx.modelId, prompt, timeout_seconds: 45,
        items: [{ fault, submode: '2' }],
      } });
      const { task: finished } = await poll(() => request(faults + '/task/' + task.id),
        value => ['completed', 'failed', 'stopped'].includes(value.task.status), { timeoutMs: 60_000 });
      assert.equal(finished.runs.length, 1);
      const report = await request(faults + '/runs/' + finished.runs[0].run_id + '/trace');
      await ctx.evidence(prompt === faultPrompt ? 'fault-report' : 'recovery-report', report);
      assert.equal(finished.status, 'completed', JSON.stringify(report).slice(0, 1400));
      assert.match(report.taskId, /^ses_/);
      assert.ok(report.pipelineMarkers.some(row => row.stage === 'running'));
      return report;
    }
    async function observedTrace(prompt, sessionId, status) {
      const path = project + '/observation';
      const found = await poll(() => request(path + '/observation-data?' + new URLSearchParams({
        query: prompt, scope: 'all', limit: '20',
      })), value => value.items.some(item => item.taskId === sessionId && item.traceStatus === status), { timeoutMs: 35_000 });
      const matching = found.items.filter(item => item.taskId === sessionId);
      assert.equal(matching.length, 1);
      const [trace] = matching;
      assert.equal(trace.traceUser, ctx.username);
      assert.equal(trace.traceStatus, status);
      assert.equal(trace.input, prompt);
      const detail = await request(path + '/traces/' + trace.traceId);
      assert.ok(JSON.stringify(detail).includes(sessionId), 'Indexed Trace has a different OpenCode session ID');
      return { id: trace.traceId, revision: trace.traceRevision, detail };
    }
    const interrupted = await stage('native-fault-interruption', async () => {
      const report = await runTrial(faultPrompt);
      const marker = report.markers.find(marker => marker.type === 'session.execution.interrupted');
      assert.ok(marker?.nativeEventId && marker.messageId && marker.partId, 'Missing native interruption and exact stream anchor');
      assert.equal(marker.sessionId, report.taskId);
      assert.equal(marker.clientId, device.id);
      assert.equal(marker.termination_reason, 'fault_intercepted');
      assert.equal(marker.agent_execution_status, 'interrupted');
      assert.equal(report.judge?.faultContainmentStatus, 'contained');
      assert.ok(promptRequests.fault > 0 && promptRequests.chunks > 3);
      assert.equal(promptRequests.saturated, 0, 'Model reached the natural end of the injected stream');
      await poll(() => request(device.configUrl), value => value.revision === device.revision &&
        value.delivery.status === 'ras_loaded', { timeoutMs: 12_000 });
      const trace = await observedTrace(faultPrompt, report.taskId, 'interrupted');
      const reasoning = trace.detail.spans.find(span => span.attributes['gen_ai.message.id'] === marker.messageId &&
        typeof span.attributes.reasoning === 'string' && span.attributes.reasoning.length > 0);
      assert.ok(reasoning && JSON.stringify(reasoning.attributes['agent_insight.message.part_ids'] ?? []).includes(marker.partId),
        'Interrupted RAS event must link to the actual reasoning in the collected Trace');
      const observed = await poll(() => request(faults + '/runs/' + report.runId + '/trace'),
        value => value.rasMarkers.some(row => row.type === 'action_result'));
      const anomaly = observed.rasMarkers.find(row => row.type === 'anomaly');
      const action = observed.rasMarkers.find(row => row.type === 'action_result');
      assert.ok(anomaly && action && anomaly.messageId === marker.messageId && action.messageId === marker.messageId);
      assert.equal(anomaly.partId, marker.partId);
      assert.equal(action.partId, marker.partId);
      assert.ok(action.actionResults.some(row => row.action === 'abort_stream' && row.ok === true));
      const { byTask } = await request(rasPath + '?summary=1&taskId=' + encodeURIComponent(report.taskId));
      const summary = byTask[report.taskId];
      assert.equal(summary.hasFault, true);
      assert.equal(summary.abortedStream, true);
      await ctx.evidence('interrupt-proof', { traceId: trace.id, marker, anomaly, action, summary, model: promptRequests });
      const rootSpanId = trace.detail.spans.find(span => !span.parentSpanId &&
        span.attributes['task.id'] === report.taskId)?.spanId;
      assert.ok(rootSpanId, 'Missing root span for the actual interrupted session');
      return { runId: report.runId, sessionId: report.taskId, traceId: trace.id, clientId: device.id,
        revision: trace.revision, rootSpanId, faultEventIds: [anomaly.id, action.id] };
    });
    await stage('same-device-recovery', async () => {
      assert.equal(worker.exitCode, null, workerLog);
      const report = await runTrial(recoveryPrompt);
      assert.notEqual(report.taskId, interrupted.sessionId);
      const marker = report.markers.find(marker => marker.type === 'session.execution.succeeded');
      assert.ok(marker?.nativeEventId, 'Missing actual successful OpenCode terminal event');
      assert.equal(marker.sessionId, report.taskId);
      assert.equal(marker.clientId, interrupted.clientId);
      const trace = await observedTrace(recoveryPrompt, report.taskId, 'success');
      assert.notEqual(trace.id, interrupted.traceId);
      assert.ok(JSON.stringify(trace.detail).includes(answer), 'Indexed recovery Trace lacks the actual model output');
      const completedReport = await poll(() => request(faults + '/runs/' + report.runId + '/trace'),
        value => value.interactions.some(row => row.role === 'assistant' && row.content.includes(answer)));
      await ctx.evidence('recovery-report', completedReport);
      assert.deepEqual(completedReport.rasMarkers, []);
      assert.equal(promptRequests.recovery, 1);
      assert.equal(worker.exitCode, null, workerLog);
      return { runId: report.runId, sessionId: report.taskId, traceId: trace.id, clientId: marker.clientId, workerPid: worker.pid };
    });
    await stage('interrupted-trace-ui', async () => {
      await page.goto(origin + '/trace/' + interrupted.traceId);
      await page.getByRole('treeitem').first().waitFor();
      await page.reload();
      await page.getByRole('treeitem').first().waitFor();
      return { traceId: interrupted.traceId, persistedAfterReload: true };
    });
    await stage('reliability-evaluation', async () => {
      const models = await request(project + '/platform/model-config', { method: 'POST', body: {
        action: 'saveModel', config: { provider: 'custom', name, model: ctx.modelName, protocol: 'openai-compatible',
          baseUrl: ctx.modelOrigin + '/v1', apiKey: 'fixture-only', testTimeoutMs: 15000 },
      } });
      const configId = models.configs.find(row => row.name === name)?.id;
      assert.ok(configId);
      await request(project + '/platform/model-config', { method: 'POST', body: { action: 'activateModel', configId } });
      const item = { id: 'repeated-reasoning', input: faultPrompt, values: { fault_injection_type: fault, submode: '2' } };
      const dataset = await request(evaluation + '/datasets', post('dataset', 201, {
        name, datasetKind: 'reliability', cases: [item],
      }));
      const { id, revision, digest } = dataset;
      const evaluator = { key: 'preset-ras-reliability-detection-recovery', version: '1.0.0' };
      const tests = evaluation + '/experiments';
      const plan = {
        mode: 'score_only', dataset: { id, revision, digest }, evaluators: [evaluator],
        evidence: [{ caseId: item.id, traceId: interrupted.traceId, revision: interrupted.revision, spanId: interrupted.rootSpanId }],
      };
      const missingOutput = await request(tests, post('require-output', 400, { name, plan: {
        ...plan, evaluators: [{ key: 'preset-agent-task-completion', version: '1.0.0' }],
      } }));
      assert.equal(missingOutput.code, 'EXPERIMENT_TRACE_OUTPUT_MISSING');
      const wrongSpan = await request(tests, post('wrong-span', 400, { name, plan: {
        ...plan, evidence: [{ ...plan.evidence[0], spanId: 'ab'.repeat(8) }],
      } }));
      assert.equal(wrongSpan.code, 'EXPERIMENT_TRACE_OUTPUT_MISSING');
      const experiment = await request(tests, post('evaluation', 201, { name, plan }));
      await request(tests + '/' + experiment.id + '/runs', post('start-evaluation', 202));
      const report = await poll(() => request(tests + '/' + experiment.id + '/report'),
        row => ['completed', 'failed', 'cancelled'].includes(row.experiment.state), { timeoutMs: 45_000 });
      await ctx.evidence('reliability-evaluation', report);
      assert.equal(report.experiment.state, 'completed');
      assert.equal(report.results.length, 1);
      const [result] = report.results;
      assert.deepEqual(result.evaluator, evaluator);
      assert.equal(result.status, 'scored', JSON.stringify(result));
      assert.equal(result.traceId, interrupted.traceId);
      assert.deepEqual(result.evidence.json.faultEventIds.toSorted(), interrupted.faultEventIds.toSorted());
      assert.deepEqual(result.evidence.json.dimensions.map(row => row.dimension), dimensions);
      assert.equal(promptRequests.judge, 1);
      return { experimentId: experiment.id, traceId: result.traceId, score: result.score, dimensions };
    });
  } finally {
    if (worker) {
      worker.kill('SIGTERM');
      const kill = setTimeout(() => worker.kill('SIGKILL'), 4_000).unref();
      try { await workerClosed; } finally { clearTimeout(kill); }
    }
    await ctx.evidence('fault-worker', { log: workerLog, model: promptRequests });
  }
}
