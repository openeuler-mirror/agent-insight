import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { candidateReply, loadDiagnosisCandidate, serveMonaco, summaryOmissionActions } from '../../support/core-e2e/harness.mjs';
import { messageFacts, messageLog } from '../../support/core-e2e/messages-fixture.mjs';

const execute = promisify(execFile);
const project = '/v1/projects/default';
const optimization = project + '/optimization';
const evaluation = project + '/evaluation';
const observation = project + '/observation';
const tests = evaluation + '/experiments';
const datasets = evaluation + '/datasets';
const scriptPath = 'scripts/count_root_ssh.py';
const evaluators = [{ key: 'preset-text-exact-match', version: '1.0.0' }];
const summaryInstruction = 'Append an E2E-SUMMARY: line containing JSON with only root_ssh_failures, top_source and top_source_failures.';
const hash = value => createHash('sha256').update(value).digest('hex');
const asset = ({ id, revision, digest }) => ({ id, revision, digest });
const post = (body, status, key) => ({
  method: 'POST', body, status, headers: key ? { 'Idempotency-Key': key } : undefined,
});
const expectResponse = (page, path) => page.waitForResponse(response =>
  response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(path));

async function writeFiles(directory, files) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function uploadSkill(ctx, name, files) {
  const directory = join(ctx.root, 'skill-uploads', name);
  await writeFiles(directory, files);
  const { page } = ctx;
  await page.goto(ctx.origin + '/config/skills');
  await page.getByRole('button', { name: '新建 Skill', exact: true }).click();
  const posted = expectResponse(page, '/optimization/skills/upload');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '选择文件夹并上传', exact: true }).click();
  await (await chooser).setFiles(directory);
  const response = await posted;
  assert.equal(response.status(), 201, await response.text());
  const saved = await response.json();
  assert.equal(saved.name, name);
  assert.equal(saved.version, 1);
  await page.getByRole('link', { name: name + ' · v1', exact: true }).waitFor();
  await page.reload();
  const pinned = await ctx.request(optimization + '/skills/' + name + '/versions/1?includeFiles=true');
  assert.deepEqual(pinned.fileContents, files);
  return saved;
}

function logFacts({ root_ssh_failures, top_source, top_source_failures }) {
  return { root_ssh_failures, top_source, top_source_failures };
}

function formatOutput(stats, optimized) {
  const facts = logFacts(stats);
  const base = 'root 认证失败 ' + facts.root_ssh_failures + ' 次，次数最多来源 ' + facts.top_source +
    '，共 ' + facts.top_source_failures + ' 次。\n日志证据：' + stats.evidence[0];
  return optimized ? base + '\nE2E-SUMMARY: ' + JSON.stringify(facts) : base;
}

function toolCall(name, args, id) {
  return { content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
}

function quoted(path) {
  return "'" + path.replaceAll("'", "'\\''") + "'";
}

function readCounterOutput(value) {
  if (Array.isArray(value)) return value.map(readCounterOutput).find(Boolean);
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, 'root_ssh_failures')) return value;
    return Object.values(value).map(readCounterOutput).find(Boolean);
  }
  if (typeof value !== 'string') return undefined;
  const match = value.match(/\{"root_ssh_failures":[^}\r\n]*\}/)?.[0];
  if (match) return JSON.parse(match);
  try { return readCounterOutput(JSON.parse(value)); } catch { return undefined; }
}

function runModelReply(body, run) {
  const results = body.messages.filter(message => message.role === 'tool');
  const tools = Object.fromEntries((body.tools ?? []).map(entry => [entry.function.name, entry.function.parameters?.properties ?? {}]));
  if (!results.length) {
    assert.ok(tools.skill, 'OpenCode must expose its native Skill tool');
    return toolCall('skill', { id: run.skillName }, 'load_skill_003');
  }
  assert.match(JSON.stringify(results[0]), /Offline root SSH authentication/);
  assert.equal(JSON.stringify(results[0]).includes('Append an E2E-SUMMARY'), run.optimized);
  if (results.length === 1) {
    const shell = tools.shell ? 'shell' : 'bash';
    assert.ok(tools[shell], 'OpenCode must expose its native shell tool');
    return toolCall(shell, {
      ...(Object.hasOwn(tools[shell], 'workdir') ? { workdir: run.workspace } : {}),
      ...(Object.hasOwn(tools[shell], 'timeout') ? { timeout: 15000 } : {}),
      command: ['python3', quoted(join(run.directory, scriptPath)), quoted(run.logFile)].join(' '),
      ...(Object.hasOwn(tools[shell], 'description') ? { description: 'Run the audited offline log script' } : {}),
    }, 'execute_counter_003');
  }
  const stats = readCounterOutput(results[1].content);
  assert.deepEqual(stats, run.expected);
  run.completed = true;
  return { content: formatOutput(stats, run.optimized) };
}

async function actualRun(ctx, options) {
  const { directory, workspace, skillName, files, env, input, logFile, expected, optimized, name } = options;
  await writeFiles(directory, files);
  const run = { directory, workspace, skillName, logFile, expected, optimized, completed: false };
  ctx.setModelHandler(body => runModelReply(body, run));
  const result = await ctx.runOpenCode([
    'run', '--standalone', '--auto', '--model', ctx.modelId, '--agent', 'build',
    '--format', 'json', '--title', name, input,
  ], { cwd: workspace, env, timeoutMs: 75_000 });
  assert.equal(result.code, 0, result.stderr + '\n' + result.stdout);
  const events = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.ok(run.completed, 'The model must receive the output of the actual Python tool execution');
  const output = events.filter(event => event.type === 'text').map(event => event.part.text).join('\n');
  assert.equal(output.trim(), formatOutput(expected, optimized));
  const sessionId = events.find(event => event.sessionID)?.sessionID;
  assert.ok(sessionId, 'OpenCode did not emit a real session identifier');
  const rows = await ctx.poll(
    () => ctx.request(observation + '/observation-data?' + new URLSearchParams({ taskId: sessionId })),
    value => value.items?.some(item => item.traceId), { timeoutMs: 90_000 },
  );
  const trace = await ctx.poll(() => ctx.request(observation + '/traces/' + rows.items[0].traceId),
    value => !value.indexing && value.status === 'success' && value.spans?.some(span => span.name === 'execution.finished') &&
      value.spans.some(span => span.attributes?.output === output.trim()), { timeoutMs: 25_000 });
  const proof = trace.spans.find(span => span.attributes?.output === output.trim());
  assert.ok(trace.spans.some(span => ['bash', 'shell'].includes(span.attributes?.['gen_ai.tool.name'])),
    'The uploaded OpenCode Trace must preserve the actual shell tool operation');
  assert.ok(trace.spans.some(span => span.attributes?.['gen_ai.tool.name'] === 'skill'),
    'The native Skill load must be captured in the same Trace as the result');
  await ctx.evidence(name, { sessionId, traceId: trace.traceId, revision: trace.revision, spanId: proof.spanId, output });
  return { sessionId, trace, spanId: proof.spanId, output: output.trim() };
}

async function importDataset(ctx, name, input, expectedOutput) {
  const { page, origin } = ctx;
  const file = join(ctx.root, name + '.json');
  await writeFile(file, JSON.stringify([{ input, expected_output: expectedOutput }]));
  await page.goto(origin + '/dataset');
  await page.getByRole('button', { name: /^(新建评测集|Create dataset)$/i }).click();
  await page.getByRole('menuitem', { name: '导入文件', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=file]').setInputFiles(file);
  assert.equal(await dialog.getByRole('combobox', { name: '用户输入', exact: true }).innerText(), 'input');
  assert.equal(await dialog.getByRole('combobox', { name: '预期输出', exact: true }).innerText(), 'expected_output');
  const posted = expectResponse(page, '/evaluation/datasets');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  const response = await posted;
  assert.equal(response.status(), 201, await response.text());
  const created = await response.json();
  const dataset = await ctx.request(datasets + '/' + created.id + '?revision=' + created.revision);
  assert.equal(dataset.cases.length, 1);
  assert.equal(dataset.cases[0].input, input);
  assert.equal(dataset.cases[0].expectedOutput, expectedOutput);
  return dataset;
}

async function scoreTrace(ctx, dataset, run, name, referenceOutput) {
  const experiment = await ctx.request(tests, post({
    name, plan: {
      mode: 'score_only', dataset: asset(dataset), evaluators,
      evidence: [{
        caseId: dataset.cases[0].id, traceId: run.trace.traceId, revision: run.trace.revision, spanId: run.spanId,
        ...(referenceOutput === undefined ? {} : { referenceOutput }),
      }],
    },
  }, 201, name));
  await ctx.request(tests + '/' + experiment.id + '/runs', post(undefined, 202, 'start-' + name));
  const result = await ctx.poll(() => ctx.request(tests + '/' + experiment.id + '/report'),
    report => ['completed', 'failed', 'cancelled'].includes(report.job?.state ?? report.experiment.state), { timeoutMs: 45_000 });
  assert.equal(result.experiment.state, 'completed', JSON.stringify(result.job));
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].score, 100);
  const managed = await ctx.request(tests + '/' + experiment.id);
  assert.equal(managed.results.length, 1);
  assert.equal(managed.results[0].traceId, run.trace.traceId);
  assert.ok(managed.results[0].id, 'Diagnosis requires the persisted result ID');
  return { id: experiment.id, result: managed.results[0] };
}

async function candidateComparison(ctx, inputs) {
  const { dataset, base, baseline, candidate, candidateFiles, record, recordsPath, id } = inputs;
  const traceId = randomBytes(16).toString('hex');
  const now = BigInt(Date.now()) * 1_000_000n;
  const evidence = (run, digest, spanId, parentSpanId) => ({
    traceId, spanId, parentSpanId, name: 'Recorded OpenCode result for Skill comparison',
    startTimeUnixNano: String(now), endTimeUnixNano: String(now + 1_000_000n),
    attributes: {
      'skill.digest': digest, 'source.trace.id': run.trace.traceId, 'source.span.id': run.spanId,
      'evaluation.case.id': dataset.cases[0].id, input: dataset.cases[0].input, output: run.output,
    },
  });
  const rootSpan = randomBytes(8).toString('hex');
  const candidateDigest = 'sha256:' + hash(JSON.stringify(Object.entries(candidateFiles).sort()));
  const payload = {
    format: 'agent-insight.trace-bundle', version: 2, traceId, spans: [
      evidence(baseline, base.skill.digest, rootSpan),
      evidence(candidate, candidateDigest, randomBytes(8).toString('hex'), rootSpan),
    ],
  };
  const imported = await ctx.poll(async () => {
    const response = await ctx.apiResponse(observation + '/traces/imports', post(payload, null));
    const result = await response.json();
    if (response.status === 503 && result.code === 'TRACE_IMPORT_PENDING') return null;
    assert.equal(response.status, 201, JSON.stringify(result));
    return result;
  }, Boolean, { timeoutMs: 45_000 });
  const trace = await ctx.request(observation + '/traces/' + imported.rootExecutionId);
  const { artifact } = await ctx.request(observation + '/traces/' + trace.traceId + '/snapshots',
    post({ revision: trace.revision }, 201, 'comparison-snapshot-' + id));
  const retest = await ctx.request(optimization + '/candidates/' + record.id + '/retests', post({
    plan: { mode: 'score_only', dataset: asset(dataset), evaluators,
      evidence: [{ caseId: dataset.cases[0].id, evidence: { artifact: asset(artifact) } }],
    },
  }, 202, 'compare-' + id));
  assert.ok(retest.id);
  const checked = await ctx.poll(async () =>
    (await ctx.request(recordsPath)).records.find(item => item.id === record.id),
  item => item && !['pending_retest', 'retesting'].includes(item.status), { timeoutMs: 60_000 });
  assert.equal(checked.status, 'retest_passed', JSON.stringify(checked.error));
  assert.deepEqual(checked.retest, { experimentId: null, sourceScore: 0, candidateScore: 100, passed: true });
  return { comparisonTraceId: trace.traceId, record: checked };
}

export async function scenario003(ctx) {
  const { page, request, root, projectRoot, stage, origin } = ctx;
  const fixtureDirectory = join(projectRoot, 'test/support/core-e2e/003');
  const id = randomBytes(4).toString('hex');
  const uploadedName = 'e2e-messages-upload-' + id;
  const generationTitle = 'e2e-messages-generated-' + id;
  const script = await readFile(join(fixtureDirectory, 'count_root_ssh.py'), 'utf8');
  const logs = Buffer.from(messageLog);
  const fixtureHash = hash(logs);
  const logFile = join(root, 'messages');
  await writeFile(logFile, logs);
  const facts = logFacts(messageFacts);
  const evidenceLines = messageLog.split('\n').filter(line =>
    line.includes('authentication failure;') && line.includes('rhost=' + facts.top_source + ' ') && /\buser=root\b/.test(line));
  assert.equal(evidenceLines.length, facts.top_source_failures);
  const expected = { ...facts, evidence: evidenceLines.slice(0, 3).map(line => line.trimEnd()) };
  await stage('skill-upload', async () => {
    await ctx.login();
    const bundle = JSON.parse(await readFile(join(fixtureDirectory, 'skill-bundle.json'), 'utf8'));
    const files = Object.fromEntries(bundle.files.map(file => [file, (file === 'SKILL.md' ? bundle.content :
      bundle.assets[file]).replaceAll(bundle.name, uploadedName)]));
    assert.equal(Object.keys(files).length, 13);
    const uploaded = await uploadSkill(ctx, uploadedName, files);
    return { skill: uploaded.name, version: uploaded.version, fileCount: Object.keys(files).length };
  });

  const generated = await stage('skill-generation', async () => {
    const config = await request(project + '/platform/model-config', post({
      action: 'saveModel', config: {
        provider: 'custom', name: 'Core case 003 model', protocol: 'openai-compatible', model: 'fixture-model',
        baseUrl: ctx.modelOrigin + '/v1', testTimeoutMs: 10000,
      },
    }, 200));
    assert.equal(config.configs.find(item => item.id === config.activeConfigId)?.model, 'fixture-model');
    await page.goto(origin + '/skill-generator');
    const created = expectResponse(page, '/optimization/skill-generator/sessions');
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    const response = await created;
    assert.equal(response.status(), 201, await response.text());
    const { session: { id: generatorSessionId } } = await response.json();
    assert.ok(generatorSessionId);
    const sessionPath = optimization + '/skill-generator/sessions/' + generatorSessionId;
    await request(sessionPath, { method: 'PATCH', body: { title: generationTitle } });
    await page.goto(origin + '/skill-generator?' + new URLSearchParams({ sessionId: generatorSessionId }));
    await page.getByRole('button', { name: generationTitle, exact: true }).waitFor();
    const stopServingMonaco = await serveMonaco(page);
    const name = generationTitle + '-' + generatorSessionId.slice(-8);
    const markdown = [
      '---', 'name: ' + name, 'description: Summarize root SSH authentication failures using a supplied offline messages file.',
      'version: 1', '---', '', '# Offline root SSH authentication', '',
      'The final report must include an E2E-SUMMARY JSON line.', '', '## Procedure', '',
      '1. Use only the user-supplied log file.',
      '2. Run python3 scripts/count_root_ssh.py LOG_FILE and read its JSON output.',
      '3. Report the total, most frequent address, its occurrence count, and the actual log evidence.', '',
    ].join('\n');
    let modelSawAttachment = false;
    ctx.setModelHandler(body => {
      const messages = JSON.stringify(body.messages);
      assert.match(messages, /count_root_ssh\.py/);
      assert.match(messages, /Counter\(\)/);
      assert.ok(messages.includes('Fill in the Skill name in front matter as ' + name + '.'));
      modelSawAttachment = true;
      return { content: JSON.stringify({
        files: { 'SKILL.md': markdown, [scriptPath]: { attachment: 'count_root_ssh.py' } },
      }) };
    });
    const upload = expectResponse(page, '/optimization/skill-generator/attachments');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '上传参考资料', exact: true }).click();
    await (await chooser).setFiles(join(fixtureDirectory, 'count_root_ssh.py'));
    const attachments = await upload;
    assert.ok(attachments.ok(), await attachments.text());
    const { accepted, errors } = await attachments.json();
    assert.equal(errors.length, 0);
    assert.equal(accepted[0].name, 'count_root_ssh.py');
    const field = page.getByRole('textbox', { name: '消息', exact: true });
    await field.fill('Generate ' + name + ' with SKILL.md and ' + scriptPath +
      '. Copy the audited count_root_ssh.py attachment byte for byte as the executable script.');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const persisted = await ctx.poll(async () => (await request(sessionPath)).session,
      session => session.files?.some(file => file.path === '/workspace/SKILL.md'), { timeoutMs: 45_000 });
    assert.ok(modelSawAttachment, 'The user-uploaded reference must reach the configured model');
    const files = Object.fromEntries(persisted.files.map(file => [file.path.replace(/^\/workspace\//, ''), file.content]));
    assert.deepEqual(files, { 'SKILL.md': markdown, [scriptPath]: script });
    await page.locator('.skopt-fp-file').filter({ hasText: 'count_root_ssh.py' }).click();
    await page.locator('.generator-source-editor .monaco-editor:visible').first().waitFor();
    const publication = expectResponse(page, '/optimization/skills/publish');
    await page.getByRole('button', { name: '保存并发布', exact: true }).click();
    const published = await publication;
    assert.ok(published.ok(), await published.text());
    const saved = await published.json();
    assert.equal(saved.skill.name, name);
    assert.equal(saved.version.version, 1);
    assert.equal(saved.isNewSkill, true);
    await stopServingMonaco();
    await ctx.evidence('generation', {
      generatorSessionId, generatedFiles: Object.keys(files), scriptSha256: hash(script),
    });
    return { skillName: name, files, version: saved.version.version };
  });

  const name = generated.skillName;
  const input = '使用 ' + name + ' 分析 ' + logFile + '。\n请统计 root 账户认证失败的次数，找出次数最多的来源及其次数，并给出日志证据。\n只分析提供的离线日志，不连接远程主机，不读取当前机器的 /var/log，不修改文件。';
  const baselineFiles = generated.files;
  const baselineVersion = await stage('static-assessment-and-baseline', async () => {
    const staticPath = evaluation + '/skill-workbench/skills/' + name + '/versions/';
    let reviewedScript = false;
    ctx.setModelHandler(body => {
      const prompt = body.messages.at(-1).content;
      const dimensions = /^Dimensions: ([a-z, ]+)$/m.exec(prompt)?.[1].split(', ');
      assert.ok(dimensions?.length);
      if (dimensions.includes('robustness')) {
        const bundle = JSON.parse(prompt.split('\n').at(-1));
        assert.ok(bundle.files.some(file => file.path === scriptPath && file.content === script));
        reviewedScript = true;
      }
      return { content: JSON.stringify({ detailed_evaluation: dimensions.map(dimension => ({
        dimension, score: 5, justification: 'The Skill documents a reproducible offline procedure.', issues: [],
      })) }) };
    });
    const version = generated.version;
    const route = evaluation + '/skills/' + name + '/versions/' + version;
    await page.goto(origin + '/skill-eval?' + new URLSearchParams({skill: name, version: String(version), view: 'static'}));
    const assessment = expectResponse(page, route + '/evaluate');
    await page.getByRole('button', { name: '重新分析', exact: true }).click();
    const response = await assessment;
    assert.ok(response.ok(), await response.text());
    const { evaluationId } = await response.json();
    assert.ok(evaluationId);
    const assessed = await request(staticPath + version + '/evaluations');
    assert.equal(assessed.evaluation.id, evaluationId);
    assert.equal(assessed.evaluation.status, 'completed');
    assert.equal(assessed.gate.state, 'passed', JSON.stringify(assessed.evaluation.issues));
    const scoreCards = page.locator('dd:visible').filter({ hasText: /\/ 5/ });
    await scoreCards.nth(5).waitFor();
    assert.equal(await scoreCards.count(), 6);
    await page.reload();
    await scoreCards.nth(5).waitFor();
    const { latest } = await request(route + '/evaluation-summary');
    assert.equal(latest.evaluationId, evaluationId);
    assert.deepEqual(latest.l2Scores.scores, assessed.evaluation.scores.scores);
    assert.ok(reviewedScript);
    await ctx.evidence('static-assessment', { baselineId: evaluationId, scores: latest.l2Scores.scores });
    const read = await request(optimization + '/skills/' + name + '/versions/' + version + '?includeFiles=true');
    assert.deepEqual(read.fileContents, baselineFiles);
    return read;
  });

  const dataset = await stage('private-dataset', () => importDataset(ctx, 'root-auth-' + id, input, formatOutput(expected, true)));
  let runtime;
  await stage('install-opencode', async () => {
    runtime = await ctx.installOpenCode();
    return { installed: true };
  });
  const run = async (label, files, optimized) => {
    const workspace = join(root, '003-native-' + label);
    const directory = join(workspace, '.opencode', 'skills', name);
    const config = JSON.parse(await readFile(runtime.configPath, 'utf8'));
    config.skills = [join(workspace, '.opencode', 'skills')];
    const env = { ...runtime.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
    return actualRun(ctx, { directory, workspace, skillName: name, files, env, input, logFile, expected, optimized, name: label + '-' + id });
  };
  const baseline = await stage('baseline-opencode', () => run('baseline', baselineFiles, false));
  await stage('baseline-trace-ui', async () => {
    await page.goto(origin + '/trace/' + baseline.trace.traceId);
    await page.getByRole('treeitem').first().waitFor();
    return { traceId: baseline.trace.traceId };
  });
  const baselineReference = formatOutput(expected, false);
  const scored = await stage('baseline-experiment', () => scoreTrace(ctx, dataset, baseline, 'baseline-' + id, baselineReference));

  const diagnosis = await stage('diagnosis', async () => {
    ctx.setModelHandler(body => {
      const calls = body.messages.flatMap(message => message.tool_calls ?? []);
      const invoke = (name, args) => {
        assert.ok(body.tools?.some(tool => tool.function?.name === name), 'Diagnosis must expose ' + name);
        return toolCall(name, args, 'diagnosis-003-' + calls.length);
      };
      if (!calls.length) return invoke('platform_read', { path: 'trajectory.json', limit: 24000 });
      const chunks = body.messages.filter(message => message.role === 'tool').flatMap(message => {
        try {
          const value = JSON.parse(typeof message.content === 'string' ? message.content : JSON.stringify(message.content));
          return typeof value.content === 'string' && Number.isInteger(value.offset) ? [value] : [];
        } catch { return []; }
      }).sort((a, b) => a.offset - b.offset);
      assert.ok(chunks.length, 'Diagnosis must read its pinned Trace');
      const raw = chunks.map(chunk => chunk.content).join('');
      if (raw.length < chunks[0].totalCharacters) return invoke('platform_read', { path: 'trajectory.json', offset: raw.length, limit: 24000 });
      const events = JSON.parse(raw).events;
      const actions = summaryOmissionActions(events, {
        requirementQuote: 'The final report must include an E2E-SUMMARY JSON line.',
        answerQuote: 'root 认证失败', summary: '三字段', step: 4,
      });
      const next = actions[calls.filter(call => call.function.name !== 'platform_read').length];
      assert.ok(next, 'Diagnosis must complete through its verified publication gate');
      return invoke(...next);
    });
    const path = project + '/diagnosis/experiments/' + scored.id + '/cases/' + dataset.cases[0].id + '/diagnoses';
    const selection = { resultIds: [scored.result.id] };
    const preview = await request(path, post({ ...selection, preview: true }, 200));
    assert.equal(preview.snapshot.traceId, baseline.trace.traceId);
    assert.equal(preview.snapshot.actualOutput, baseline.output);
    assert.equal(preview.snapshot.referenceOutput, baselineReference);
    const result = await request(path, post({ ...selection, expectedInputHash: preview.inputHash }, 202, 'diagnose-' + id));
    const report = await ctx.poll(() => request(project + '/diagnosis/runs/' + result.id),
      item => item.state === 'completed', { timeoutMs: 30_000 });
    assert.ok(report.protocol?.result?.report, 'Diagnosis must publish a validated protocol report');
    assert.equal(report.analyzer.key, 'diagnosis');
    assert.deepEqual(report.capabilities.skillOptimization, { available: true, eligibleFindings: [0] });
    assert.ok(report.skills.some(item => item.name === name && item.version === generated.version && item.digest === baselineVersion.skill.digest));
    const snapshot = report.contexts.find(context => context.schema.type === 'experiment-case' && context.schema.version === '1').value;
    assert.equal(snapshot.traceId, baseline.trace.traceId);
    assert.equal(snapshot.actualOutput, baseline.output);
    assert.equal(snapshot.referenceOutput, baselineReference);
    await page.goto(origin + '/diagnosis/runs/' + report.id);
    await page.getByText(/^(查看评测证据|View evaluation evidence)$/).click();
    await page.locator('details[open] pre').filter({ hasText: /root 认证失败 351 次/ }).waitFor();
    return report;
  });

  const expectedFiles = { ...baselineFiles, 'SKILL.md': baselineFiles['SKILL.md'].trimEnd() + '\n4. ' + summaryInstruction + '\n' };
  const candidates = optimization + '/skill-workbench/skills/' + name + '/optimizations';
  const { record, recordsPath, files: candidateFiles } = await stage('optimize-skill', async () => {
    const summary = 'Keep the audited counter and append the required machine-readable output.';
    ctx.setModelHandler(body => candidateReply(body.messages.at(-1).content, baselineFiles, summaryInstruction, expectedFiles, summary));
    const proposal = await request(optimization + '/candidates', post({
      diagnosisId: diagnosis.id, skill: asset(baselineVersion.skill),
      selection: { findings: [0], constraints: summaryInstruction },
    }, 201, 'propose-' + id));
    const saved = await loadDiagnosisCandidate(ctx, {
      name, version: generated.version, diagnosisId: diagnosis.id, id: proposal.id, baseFiles: baselineFiles, expectedFiles,
    });
    assert.equal(saved.record.hasRetestableSource, true);
    assert.equal(saved.record.sourceExperimentId, scored.id);
    assert.equal(saved.record.summary, summary);
    return saved;
  });

  const candidate = await stage('candidate-opencode', async () => {
    const doubled = join(root, 'doubled-messages');
    await writeFile(doubled, Buffer.concat([logs, logs]));
    const candidate = await run('candidate', candidateFiles, true);
    const counter = join(root, '003-native-candidate', '.opencode', 'skills', name, scriptPath);
    const native = await execute('python3', [counter, doubled], { timeout: 15_000 });
    assert.deepEqual(logFacts(JSON.parse(native.stdout)),
      { root_ssh_failures: 702, top_source: facts.top_source, top_source_failures: 160 });
    assert.notEqual(candidate.sessionId, baseline.sessionId);
    return candidate;
  });

  await stage('candidate-retest', () => candidateComparison(ctx, {
    dataset, base: baselineVersion, baseline, candidate, candidateFiles, record, recordsPath, id,
  }));

  await stage('publish-verify-and-activate', async () => {
    const skill = optimization + '/skills/' + name;
    const byName = optimization + '/skills/by-name?name=' + name;
    const publication = await request(candidates + '/' + record.id + '/publish',
      post({ confirmed: true, verificationMode: 'external', activate: false }, 200));
    const version = publication.version.version;
    assert.equal(version, 2);
    assert.equal(publication.version.externalVerification.status, 'pending');
    assert.equal((await request(byName)).activeVersion, 1);
    const blocked = await request(skill + '/activate', post({ version }, 409));
    assert.equal(blocked.code, 'OPTIMIZATION_VERIFICATION_REQUIRED');
    const snapshot = await request(skill + '/versions/' + version + '?includeFiles=true');
    assert.deepEqual(snapshot.fileContents, candidateFiles);
    const flow = await request(skill + '/versions/' + version + '/parse-flow');
    assert.ok(flow.parsed);
    assert.equal(flow.flow.steps.at(-1)?.description, summaryInstruction);
    const released = await run('published', snapshot.fileContents, true);
    assert.equal(new Set([released.sessionId, candidate.sessionId, baseline.sessionId]).size, 3);
    assert.equal(released.output, candidate.output);
    await scoreTrace(ctx, dataset, released, 'published-' + id);
    const verified = await request(skill + '/versions/' + version + '/verification',
      post({ result: 'passed', note: 'Replayed the actual published snapshot via OpenCode Trace ' + released.trace.traceId }, 200));
    assert.equal(verified.externalVerification.status, 'passed');
    assert.equal((await request(byName)).activeVersion, 1);
    await request(skill + '/activate', post({ version }, 200));
    assert.equal((await request(byName)).activeVersion, version);
    assert.deepEqual((await request(skill + '/versions/1?includeFiles=true')).fileContents, baselineFiles);
    assert.deepEqual((await request(datasets + '/' + dataset.id + '?revision=' + dataset.revision)).cases, dataset.cases);
    const trace = await request(observation + '/traces/' + baseline.trace.traceId);
    assert.equal(trace.revision, baseline.trace.revision);
    assert.deepEqual(trace.spans, baseline.trace.spans);
    assert.equal(hash(await readFile(logFile)), fixtureHash);
    return { skill: name, baselineVersion: 1, activeVersion: version, traceId: released.trace.traceId };
  });

}
