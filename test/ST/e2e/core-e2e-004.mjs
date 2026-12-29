import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { candidateReply, loadDiagnosisCandidate, serveMonaco, summaryOmissionActions } from '../../support/core-e2e/harness.mjs';
import { messageFacts as facts, messageLog } from '../../support/core-e2e/messages-fixture.mjs';

const base = '/v1/projects/default';
const datasetPath = base + '/evaluation/datasets';
const experimentPath = base + '/evaluation/experiments';
const optimizationPath = base + '/optimization';
const evaluator = { key: 'preset-task-completion-no-ref', version: '1.0.0' };
const scriptFile = new URL('../../support/core-e2e/004/analyze_logs.py', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const text = value => typeof value === 'string' ? value : JSON.stringify(value ?? '');
const toolName = span => span.attributes['gen_ai.tool.name'];
const scriptTool = span => toolName(span) === 'shell';
const terminal = row => row.status === 'done' || row.status === 'failed' || row.status === 'skipped';
const skillBody = markdown => markdown.replace(/^---\s*\n[\s\S]*?\n---/, '').trim();

async function verifyDraftDiff({ page, poll }) {
  const diff = page.getByRole('region', { name: 'SKILL.md 的文件差异' });
  for (const mode of ['inline', 'split', 'inline']) {
    await diff.locator(`[data-candidate-diff-mode="${mode}"]`).click();
    // A collapsed editor still has text in the DOM. Check the visible pane and its clipping bounds.
    const editor = diff.locator('.monaco-diff-editor');
    await editor.scrollIntoViewIfNeeded();
    await poll(() => editor.evaluate(root => {
      const after = root.querySelector('.modified-in-monaco-diff-editor');
      const before = root.querySelector('.original-in-monaco-diff-editor');
      const bounds = after.getBoundingClientRect();
      const visible = [...after.querySelectorAll('.view-line')].filter(line => {
        const rect = line.getBoundingClientRect();
        return rect.height > 0 && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
      }).map(line => line.textContent).join('');
      return { height: after.clientHeight, width: after.clientWidth, originalWidth: before.clientWidth, visible };
    }), pane => pane.height >= 100 && pane.width >= 80 && (mode === 'split') === (pane.originalWidth >= 80)
      && /##\s*Step\s*3：追加/.test(pane.visible), { timeoutMs: 7000 });
  }
}

function baselineMarkdown(name) {
  return [
    '---', 'name: ' + name, 'description: Read-only offline SSH authentication failure report.', 'version: 1', '---', '',
    '# root SSH 失败分析', '',
    '只分析用户给定的离线日志，不联网、不读取其他文件、不修改日志。', '',
    '## Step 1：运行统计脚本', '',
    '使用 python3 运行本 Skill 的 scripts/analyze_logs.py，参数为用户日志的绝对路径。只接受退出码为 0 的 JSON。',
    '脚本若非零退出，则原样转述 stderr 中的原因及修复提示，立即停止，不推断事实。', '',
    '## Step 2：回答并引用证据', '',
    '报告 root_ssh_failures、top_source、top_source_failures，并引用 evidence 中的原始日志。',
    '逐项核对报告与脚本 JSON 一致。回答末尾必须追加 E2E-SUMMARY 及同源四字段 JSON。', '',
  ].join('\n');
}

const summaryStep = [
  '', '## Step 3：追加结构化摘要', '',
  '保留原有分析和证据。在回答末尾追加 E2E-SUMMARY，后接仅含 total_lines、root_ssh_failures、',
  'top_source、top_source_failures 的 JSON。这些值应全部来自实际脚本返回，严禁硬编码。', '',
].join('\n');

function toolReply(input, name, params) {
  const tool = input.tools?.find(value => value.function?.name === name)?.function;
  assert.ok(tool, 'OpenCode did not expose the native ' + name + ' tool');
  const properties = tool.parameters?.properties;
  const args = Object.fromEntries(Object.entries(params).filter(([key]) => Object.hasOwn(properties ?? {}, key)));
  for (const key of tool.parameters?.required ?? []) {
    assert.ok(Object.hasOwn(args, key), 'Missing required native ' + name + ' argument ' + key);
  }
  return { content: '', tool_calls: [{ id: 'core-004-' + name, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] };
}

function assertFacts(output) {
  assert.equal(typeof output, 'string');
  for (const value of Object.values(facts).slice(1)) assert.ok(output.includes(String(value)), 'Missing fixture fact ' + value);
}

function traceText(value) {
  if (typeof value !== 'string' || !value.startsWith('"') || !value.endsWith('"')) return value;
  try { return JSON.parse(value); } catch { return value.slice(1, -1); }
}

function scriptEvidence(output, log) {
  const json = output.match(/\{"total_lines":[^\n]+\}/)?.[0];
  assert.ok(json, 'Native shell output did not contain the script JSON');
  const { evidence, ...measured } = JSON.parse(json);
  assert.deepEqual(measured, facts);
  assert.ok(evidence?.length && evidence.every(line => log.includes(line)), 'Native script must cite exact lines from the offline fixture');
  return { evidence, measured };
}

function answerFromEvidence(output, log, candidate) {
  const { evidence, measured } = scriptEvidence(output, log);
  const answer = `root SSH 认证失败 ${measured.root_ssh_failures} 次，最高来源 ${measured.top_source}，共 ${measured.top_source_failures} 次。原始证据：${evidence[0]}`;
  return candidate ? answer + '\nE2E-SUMMARY ' + JSON.stringify(measured) : answer;
}

function terminalReport(report) {
  return ['completed', 'failed', 'cancelled'].includes(report.experiment.state);
}

export async function scenario004(ctx) {
  const { page, origin, stage, request, poll, root, evidence } = ctx;
  const name = 'e2e-trace-only-' + randomUUID().slice(0, 8);
  const prompt = 'CORE-E2E-004 ' + name + '\n请先用原生 skill 工具加载 ' + name + '，然后统计给定离线日志中 root 认证失败次数、' +
    '次数最多的来源及其次数，并引用原始日志证据。只读取给定日志，不联网或修改文件。';
  const logFile = join(root, '004-messages');
  const sourceScript = await readFile(scriptFile, 'utf8');
  const baseFiles = { 'SKILL.md': baselineMarkdown(name), 'scripts/analyze_logs.py': sourceScript };
  const feedback = '保持所有现有文件和事实，保持 scripts/analyze_logs.py 逐字不变。只在 SKILL.md 末尾追加同源四字段 E2E-SUMMARY。';
  const changedFiles = { ...baseFiles, 'SKILL.md': baseFiles['SKILL.md'] + summaryStep };
  let skill, baseline, candidate, diagnosis, firstExperiment, secondExperiment, installed, datasetsBefore;
  let activeRun;
  const nativeSessions = [];
  const datasetWrites = [];
  page.on('request', outgoing => {
    const url = new URL(outgoing.url());
    if (url.pathname.startsWith(datasetPath) && outgoing.method() !== 'GET') {
      datasetWrites.push({ method: outgoing.method(), path: url.pathname });
    }
  });

  const log = messageLog;
  const fixtureHash = sha(log);
  await writeFile(logFile, log);
  const knownEvidence = log.split('\n').find(line =>
    line.includes('authentication failure;') && line.includes('user=root') && line.includes('rhost=' + facts.top_source))?.trimEnd();
  assert.ok(knownEvidence);

  ctx.setModelHandler(async input => {
    const messages = input.messages ?? [];
    const promptText = messages.map(message => text(message.content)).join('\n');
    const toolEvidence = messages.filter(message => message.role === 'tool').map(message => text(message.content));
    if (input.tools?.some(tool => tool.function?.name === 'platform_read_context')) {
      const results = messages.filter(message => message.role === 'tool');
      if (!results.length) return toolReply(input, 'platform_read_context', {});
      const context = JSON.parse(text(results[0].content));
      assert.equal(context.executionTraceAvailable, false);
      assert.ok(context.task.results.length && context.files.length, 'Artifact diagnosis must receive scores and readable artifacts');
      if (results.length === 1) return toolReply(input, 'platform_read_artifact', {artifactId: context.files[0].id});
      const file = JSON.parse(text(results[1].content));
      assert.ok(file.content.length && file.digest.startsWith('sha256:'));
      return toolReply(input, 'platform_submit_report', {summary: '产物证据复核完成', findings: [],
        limitations: ['已读取固定产物和评分；缺少执行 Trace，无法确认内部执行原因。']});
    }
    if (input.tools?.some(tool => tool.function?.name === 'platform_read')) {
      const calls = messages.flatMap(message => message.tool_calls ?? []);
      if (!calls.length) return toolReply(input, 'platform_read', { path: 'trajectory.json', limit: 24000 });
      const chunks = messages.filter(message => message.role === 'tool').flatMap(message => {
        try {
          const value = JSON.parse(text(message.content));
          return typeof value.content === 'string' && Number.isInteger(value.offset) ? [value] : [];
        } catch { return []; }
      }).sort((left, right) => left.offset - right.offset);
      const raw = chunks.map(chunk => chunk.content).join('');
      assert.ok(chunks.length, 'Native read must return bounded file content');
      if (raw.length < chunks[0].totalCharacters) return toolReply(input, 'platform_read', {path: 'trajectory.json', offset: raw.length, limit: 24000});
      const data = JSON.parse(raw);
      assert.ok(data?.events?.length, 'Diagnosis must read the actual frozen native Trace');
      const actions = summaryOmissionActions(data.events, {
        requirementQuote: '回答末尾必须追加 E2E-SUMMARY 及同源四字段 JSON。',
        answerQuote: 'root SSH 认证失败', summary: '四字段', step: 3,
      });
      const next = actions[calls.filter(call => call.function.name !== 'platform_read').length];
      if (!next) await evidence('004-diagnosis-tool-history', messages.filter(message => message.role === 'tool'));
      assert.ok(next, 'Diagnosis fixture exhausted its approved tool sequence');
      return toolReply(input, ...next);
    }
    if (promptText.includes('Propose a revised Agent Skill that addresses these recorded findings.')) {
      return candidateReply(promptText, baseFiles, feedback, changedFiles, '追加同源四字段摘要');
    }
    if (promptText.includes('Compare the exact Skill below with archived Trace observations')) {
      assert.ok(promptText.includes(baseline.toolSpanId), 'Skill review must cite the actual analysis script span');
      assert.ok(promptText.includes(baseFiles['SKILL.md']), 'Skill review must receive the exact uploaded version');
      return { content: JSON.stringify({ summary: '读取统计脚本输出并核对原始日志证据。',
        steps: [{ actionContent: '运行统计脚本', coverage: 'covered', guidance: '保留原始脚本证据', spanId: baseline.toolSpanId },
          { actionContent: '核对统计和原始证据后回答', coverage: 'partial', guidance: '追加缺失的 E2E-SUMMARY', spanId: baseline.rootSpanId },
          { actionContent: '脚本非零退出时停止', coverage: 'not_applicable', guidance: '实际执行成功并返回四项统计' }],
        suggestions: [] }) };
    }
    if (promptText.includes('需求推断') && promptText.includes('inferred_requirements')) {
      assert.ok(promptText.includes(prompt), 'No-reference judge must receive the original Task input');
      assertFacts(promptText);
      const requirement = { content: '报告三项日志统计并保留证据', type: 'explicit', confidence: 'high' };
      return { content: JSON.stringify({ overall_reason: '已有 Trace 与本地日志证据一致。',
        inferred_requirements: [requirement], requirement_results: [{ ...requirement, verdict: 'covered', reason: '统计和证据齐全' }],
        information_sufficiency: 'sufficient', overall_analysis: '仅评分原任务结果。' }) };
    }
    if (promptText === 'Reply OK.') return { content: 'OK' };
    if (activeRun && messages.some(message => message.role === 'user' && text(message.content).includes(prompt))) {
      if (!toolEvidence.length) return toolReply(input, 'skill', { id: name });
      if (toolEvidence.length === 1) {
        assert.ok(toolEvidence[0].includes(skillBody(activeRun.files['SKILL.md'])), 'The loaded native Skill must match the fixed snapshot');
        return toolReply(input, 'shell', { workdir: activeRun.workspace,
          command: ['python3', activeRun.script, logFile].map(path => "'" + path.replaceAll("'", "'\"'\"'") + "'").join(' '), timeout: 15000 });
      }
      assert.equal(toolEvidence.length, 2);
      return { content: answerFromEvidence(toolEvidence[1], log, activeRun.candidate) };
    }
    throw new Error('Unsupported 004 model request: ' + messages.map(message => message.role).join(','));
  });

  const datasets = async () => {
    const value = await request(datasetPath);
    const rows = value.items ?? value.datasets ?? value;
    assert.ok(Array.isArray(rows), 'Dataset list response did not contain rows');
    return [...rows].sort((left, right) => left.id.localeCompare(right.id));
  };

  await stage('trace-fixture', async () => {
    await ctx.login();
    const models = await request(base + '/platform/model-config', { method: 'POST', body: {
      action: 'saveModel', config: { provider: 'custom', name: 'Trace-only fixture', model: 'fixture-model',
        protocol: 'openai-compatible', baseUrl: ctx.modelOrigin + '/v1', apiKey: 'fixture-only', testTimeoutMs: 15000 },
    } });
    const id = models.configs.find(row => row.name === 'Trace-only fixture')?.id;
    assert.ok(id);
    await request(base + '/platform/model-config', { method: 'POST', body: { action: 'activateModel', configId: id } });

    installed = await ctx.installOpenCode();
    const upload = new FormData();
    for (const [path, content] of Object.entries(baseFiles)) {
      upload.append('files', new Blob([content]), path.split('/').at(-1));
      upload.append('paths', name + '/' + path);
    }
    const saved = await request(optimizationPath + '/skills/upload', { method: 'POST', body: upload,
      headers: { 'Idempotency-Key': 'core-e2e-004-upload' }, status: 201 });
    assert.equal(saved.name, name);
    assert.equal(saved.version, 1);
    const pinned = await request(optimizationPath + '/skills/' + name + '/versions/1?includeFiles=true');
    assert.deepEqual(pinned.fileContents, baseFiles);
    skill = { ...saved, digest: pinned.skill.digest };
    datasetsBefore = await datasets();
    return { skill: name, version: saved.version, logDigest: sha(log), existingDatasets: datasetsBefore.length };
  });

  async function nativeRun(label, files, isCandidate) {
    const workspace = join(root, '004-native-' + label);
    const directory = join(workspace, '.opencode', 'skills', name);
    await mkdir(join(directory, 'scripts'), { recursive: true });
    for (const [path, content] of Object.entries(files)) {
      const filename = join(directory, path);
      await mkdir(dirname(filename), { recursive: true });
      await writeFile(filename, content, { mode: 0o600 });
    }
    const nativePrompt = prompt + ' 文件路径：' + logFile;
    const config = JSON.parse(await readFile(installed.configPath, 'utf8'));
    config.skills = [join(workspace, '.opencode', 'skills')];
    const env = { ...installed.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
    let result;
    try {
      activeRun = { workspace, files, script: join(directory, 'scripts/analyze_logs.py'), candidate: isCandidate };
      result = await ctx.runOpenCode(['run', '--standalone', '--auto', '--agent', 'build', '--model', 'fixture/fixture-model',
        '--format', 'json', '--title', name + '-' + label, nativePrompt], { cwd: workspace, env, timeoutMs: 60000 });
    } finally {
      activeRun = undefined;
    }
    assert.equal(result.code, 0, 'OpenCode ' + label + ' failed: ' + result.stderr.slice(-1200));
    const events = result.stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    assert.ok(!events.some(event => event.type === 'error'), JSON.stringify(events.filter(event => event.type === 'error')));
    const final = events.filter(event => event.type === 'text' && event.part?.text).at(-1);
    const taskId = final?.sessionID ?? final?.sessionId;
    assert.ok(taskId, 'Native OpenCode did not return a session ID and final response');
    const output = final.part.text;
    assertFacts(output);
    assert.ok(output.includes(knownEvidence));
    if (isCandidate) {
      assert.deepEqual(JSON.parse(output.split('\n').at(-1).replace(/^E2E-SUMMARY /, '')), facts);
    }
    nativeSessions.push(taskId);
    for (const [path, content] of Object.entries(files)) assert.equal(await readFile(join(directory, path), 'utf8'), content);
    assert.equal(sha(await readFile(logFile)), fixtureHash);

    const list = await poll(() => request(base + '/observation/observation-data?' + new URLSearchParams({ taskId, limit: '20' })),
      value => value.items?.filter(item => item.taskId === taskId && item.traceStatus === 'success').length === 1,
      { timeoutMs: 30000 });
    const row = list.items.find(item => item.taskId === taskId && item.traceStatus === 'success');
    const detailPath = base + '/observation/traces/' + row.traceId;
    const detail = await poll(() => request(detailPath),
      value => value.spans?.some(span => toolName(span) === 'skill') && value.spans.some(scriptTool) && !value.indexing,
      { timeoutMs: 30000 });
    await evidence('004-' + label + '-trace', detail);
    const rootSpan = detail.spans.find(span => span.spanId === detail.rootSpanId);
    assert.ok(rootSpan, 'The completed native Trace must have a root span');
    assert.equal(traceText(rootSpan.attributes.input), nativePrompt);
    assert.equal(traceText(rootSpan.attributes.output), output);
    const load = detail.spans.find(span => toolName(span) === 'skill');
    assert.match(text(load.attributes['gen_ai.tool.call.arguments']), new RegExp(name));
    assert.ok(text(load.attributes['gen_ai.tool.call.result']).includes(skillBody(files['SKILL.md'])));
    const tool = detail.spans.find(scriptTool);
    const scriptArgs = text(tool.attributes['gen_ai.tool.call.arguments']);
    assert.ok(scriptArgs.includes(logFile) && scriptArgs.includes('analyze_logs.py'));
    scriptEvidence(text(tool.attributes['gen_ai.tool.call.result']), log);
    return { taskId, id: row.traceId, executionId: row.executionId, agentName: row.agentName, output,
      revision: detail.revision, rootSpanId: rootSpan.spanId, toolSpanId: tool.spanId, rootAttributes: rootSpan.attributes,
      detail };
  }

  async function observedNativeSessions() {
    // Evaluator traces also contain the Skill name but are not native agent sessions.
    const { items } = await request(base + '/observation/observation-data?' +
      new URLSearchParams({ query: name, framework: 'opencode', limit: '20' }));
    return items.map(row => row.taskId).sort();
  }

  async function evaluate(trace, label) {
    const oldNativeRuns = await observedNativeSessions();
    assert.ok(oldNativeRuns.includes(trace.taskId));
    await page.goto(origin + '/experiments/new');
    const next = page.getByRole('button', { name: '下一步', exact: true });
    await page.getByRole('button', { name: /^基于轨迹评测/ }).click();
    const traceSearch = page.getByRole('searchbox', { name: /轨迹 ID 或任务输入/ });
    await traceSearch.fill(trace.id);
    await traceSearch.press('Enter');
    const row = page.getByRole('row').filter({ has: page.locator('td[title="' + trace.id + '"]') });
    const selection = row.getByRole('checkbox');
    assert.ok((await row.getByRole('cell').filter({ hasText: trace.id }).innerText()).includes(trace.taskId));
    await selection.click();
    await poll(() => selection.isChecked(), Boolean);
    await next.click();
    await page.getByRole('searchbox', { name: '搜索评估器名称或描述' }).fill('任务完成度（无标准答案）');
    await page.getByRole('button', { name: /^任务完成度（无标准答案）/, pressed: false }).click();
    await next.click();
    await page.locator('input[name=name]').fill(name + '-' + label);
    const [response, started] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname === experimentPath && res.request().method() === 'POST'),
      page.waitForResponse(res => res.request().method() === 'POST' &&
        new URL(res.url()).pathname.startsWith(experimentPath + '/') && new URL(res.url()).pathname.endsWith('/runs')),
      page.getByRole('button', { name: '开始实验', exact: true }).click(),
    ]);
    assert.equal(response.status(), 201, await response.text());
    const { plan } = response.request().postDataJSON();
    assert.equal(plan.mode, 'score_only');
    assert.equal(plan.dataset, undefined);
    assert.deepEqual(plan.evaluators.map(({ key, version }) => ({ key, version })), [evaluator]);
    assert.equal(plan.evidence.length, 1);
    assert.equal(plan.evidence[0].traceId, trace.id);
    assert.equal(plan.evidence[0].revision, trace.revision);
    assert.equal(plan.evidence[0].spanId, trace.rootSpanId);
    assert.equal(plan.evidence[0].referenceOutput, undefined);
    assert.equal(plan.evidence[0].contextSource, undefined);
    const { id } = await response.json();
    assert.equal(new URL(started.url()).pathname, experimentPath + '/' + id + '/runs');
    assert.equal(started.status(), 202, 'Start experiment: ' + (await started.json()).code);
    const details = experimentPath + '/' + id + '/report';
    const report = await poll(() => request(details), terminalReport, { timeoutMs: 30000 });
    assert.equal(report.experiment.state, 'completed', JSON.stringify(report));
    assert.deepEqual(report.experiment.plan, plan);
    assert.equal(report.results.length, 1);
    const result = report.results[0];
    assert.equal(result.traceId, trace.id);
    assert.equal(result.evaluator.key, evaluator.key);
    assert.equal(result.status, 'scored', JSON.stringify(result));
    assert.equal(result.minimum, 0);
    assert.ok(result.score / result.maximum >= 0.8 && result.score <= result.maximum,
      'A successful no-reference result must have a normalized score in [80,100]');
    assert.deepEqual(await observedNativeSessions(), oldNativeRuns, 'A score-only experiment must not launch another native execution');
    await page.waitForURL('**/experiments/' + id);
    return { id, result, details };
  }

  await stage('baseline-run', async () => {
    baseline = await nativeRun('baseline', baseFiles, false);
    return { taskId: baseline.taskId, traceId: baseline.id, toolSpanId: baseline.toolSpanId, snapshot: sha(baseFiles['SKILL.md']) };
  });

  await stage('baseline-evaluation', async () => {
    firstExperiment = await evaluate(baseline, 'baseline');
    return firstExperiment;
  });

  async function openTraceSkillReview() {
    await page.goto(origin + '/trace/' + baseline.id);
    await page.getByRole('button', {name: /^Skills\s*\d+$/}).click();
    await page.getByRole('region', {name: 'Skills 步骤核验', exact: true}).waitFor();
  }

  await stage('diagnosis', async () => {
    await page.goto(origin + '/trace/' + baseline.id);
    await page.locator('main header').getByRole('link', {name: '故障诊断', exact: true}).click();
    await page.waitForURL(url => url.pathname === '/diagnosis' && url.searchParams.get('executionId') === baseline.executionId);
    const checkPath = base + '/diagnosis/executions/' + baseline.executionId + '/trace-diagnosis/skills-analysis';
    assert.equal((await request(checkPath)).row, null, 'Opening diagnosis must not auto-start optional verification');
    const path = base + '/diagnosis/runs';
    const accepted = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'POST');
    await page.getByRole('button', {name: '开启分析', exact: true}).click();
    await page.getByRole('button', {name: '确认开启分析', exact: true}).click();
    const response = await accepted;
    assert.equal(response.status(), 202, await response.text());
    const {id} = await response.json();
    const archived = await poll(() => request(path + '/' + id), value => ['completed', 'failed', 'cancelled'].includes(value.state), {timeoutMs: 60000});
    assert.equal(archived.state, 'completed', JSON.stringify(archived.failure));
    assert.equal(archived.contexts?.length ?? 0, 0, 'Pure Trace diagnosis must not require an experiment Case');
    assert.deepEqual(archived.evidence.map(item => item.traceId), [baseline.id]);
    assert.deepEqual(archived.capabilities.skillOptimization, {available: true, eligibleFindings: [0]});
    assert.equal(archived.capabilities.skillVerification.executionId, baseline.executionId);
    // The report offers optimization. Independent verification stays in Trace details.
    await page.goto(origin + '/diagnosis/runs/' + id);
    await page.getByRole('tab', {name: '根因报告', exact: true}).click();
    await page.getByText('遗漏 Skill 要求的结构化摘要', {exact: true}).first().waitFor();
    await page.getByRole('link', {name: /前往 Skill 优化/}).waitFor();
    assert.equal(await page.getByRole('region', {name: 'Skills 步骤核验', exact: true}).count(), 0);
    assert.equal((await request(checkPath)).row, null, 'Opening the report must not auto-start optional verification');
    diagnosis = {archivedRunId: id, archivedSkills: archived.skills, report: archived};
    await evidence('004-diagnosis', diagnosis);
    return {runId: id, originalTraceId: baseline.id, anchor: baseline.toolSpanId};
  });

  await stage('formal-skill-binding', async () => {
    const attrs = baseline.rootAttributes;
    const version = Number(attrs['skill.version']);
    assert.equal(attrs['skill.name'], name);
    assert.equal(version, skill.version);
    assert.equal(attrs['agent_insight.skill.content_sha256'], sha(baseFiles['SKILL.md']));
    const path = base + '/diagnosis/executions/' + baseline.executionId + '/trace-diagnosis/skills-analysis';
    assert.match(skill.digest, /^sha256:[0-9a-f]{64}$/);
    assert.ok(diagnosis.archivedSkills?.some(value => value.name === name && value.version === skill.version && value.digest === skill.digest));
    await openTraceSkillReview();
    assert.equal((await request(path)).row, null, 'Opening Skills must not auto-start optional verification');
    const checkStarted = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'POST');
    await page.getByRole('button', {name: '生成 Skills 分析', exact: true}).first().click();
    assert.equal((await checkStarted).status(), 202);
    const verification = await poll(() => request(path), value => value.row && terminal(value.row), { timeoutMs: 30000 });
    assert.equal(verification.row.status, 'done', JSON.stringify(verification.row));
    const steps = verification.skillsAnalysis.keyActionResults;
    assert.deepEqual(steps.map(step => step.coverage), ['covered', 'partial', 'not_applicable']);
    assert.ok(steps[0].traceComparisonAnalysis.includes(baseline.toolSpanId));
    assert.ok(steps[1].traceComparisonAnalysis.includes(baseline.rootSpanId));
    await openTraceSkillReview();
    await page.getByText('读取统计脚本输出并核对原始日志证据。', {exact: true}).waitFor();
    await evidence('004-skill-verification', verification);
    return { traceId: baseline.id, version, verification: verification.row.id, coverage: steps.map(step => step.coverage) };
  });

  let optimization;
  const skillPath = '/skill-opt/' + encodeURIComponent(name) + '/1';
  async function openOptimizationFromReport() {
    await page.getByRole('tab', {name: '根因报告', exact: true}).click();
    const link = page.getByRole('link', {name: /前往 Skill 优化/});
    await link.waitFor();
    assert.equal(await page.getByRole('region', {name: 'Skills 步骤核验', exact: true}).count(), 0);
    assert.equal(await page.getByRole('button', {name: '生成 Skill 优化草稿'}).count(), 0);
    assert.equal(await page.locator('#diagnosis-optimization-history').count(), 0);
    await link.click();
    await page.waitForURL(url => url.pathname === skillPath && url.searchParams.get('diagnosis') === diagnosis.archivedRunId);
    const point = page.getByRole('checkbox', {name: '遗漏 Skill 要求的结构化摘要', exact: true});
    await point.waitFor();
    assert.equal(await point.isChecked(), true, 'The linked finding must be preselected without user input');
    assert.equal(await page.getByRole('combobox', {name: 'Skill', exact: true}).getAttribute('title'), name);
    assert.equal(await page.getByRole('combobox', {name: '待优化版本'}).getAttribute('title'), 'v1');
    assert.equal(await page.getByRole('link', {name: /查看诊断/}).getAttribute('href'), '/diagnosis/runs/' + diagnosis.archivedRunId);
  }

  await stage('optimization', async () => {
    await page.goto(origin + '/diagnosis/runs/' + diagnosis.archivedRunId);
    await openOptimizationFromReport();
    await page.locator('summary').filter({hasText: '补充优化要求'}).click();
    await page.getByRole('textbox', {name: /补充优化要求/}).fill(feedback);
    await page.getByRole('button', {name: '下一步，配置优化策略', exact: true}).click();
    const stopServingMonaco = await serveMonaco(page);
    const proposed = page.waitForResponse(response => new URL(response.url()).pathname === optimizationPath + '/candidates' && response.request().method() === 'POST');
    await page.getByRole('button', {name: '仅生成一版，下载后自行验证', exact: true}).click();
    const response = await proposed;
    assert.equal(response.status(), 201, await response.text());
    const payload = response.request().postDataJSON();
    const sourcePoints = [{ diagnosisId: diagnosis.archivedRunId, findingIndex: 0 }];
    assert.deepEqual(payload.sourcePoints, sourcePoints);
    assert.equal(payload.constraints, feedback);
    assert.equal(payload.verificationMode, 'manual');
    assert.equal(payload.skill.digest, skill.digest);
    const { id } = await response.json();
    await page.waitForURL(url => url.pathname === skillPath && url.searchParams.get('task') === id);
    await page.getByText('追加同源四字段摘要', {exact: true}).waitFor();
    optimization = await loadDiagnosisCandidate(ctx, {
      name, version: skill.version, sourcePoints, id, baseFiles, expectedFiles: changedFiles,
    });
    assert.equal(optimization.record.hasRetestableSource, false);
    assert.ok(!optimization.record.sourceExperimentId);
    assert.equal(optimization.record.verificationMode, 'manual');
    assert.deepEqual(optimization.record.workflow.rounds, []);
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', {name: '下载优化版本 ZIP', exact: true}).click(),
    ]);
    assert.equal(await download.failure(), null);
    await stopServingMonaco();
    await evidence('004-optimization-draft', optimization);
    return { candidateId: id, files: Object.keys(optimization.files), changes: sha(optimization.files['SKILL.md']) };
  });

  await stage('candidate-run', async () => {
    candidate = await nativeRun('candidate', optimization.files, true);
    assert.notEqual(candidate.taskId, baseline.taskId);
    assert.notEqual(candidate.id, baseline.id);
    const hash = candidate.rootAttributes['agent_insight.skill.content_sha256'];
    assert.equal(hash, sha(optimization.files['SKILL.md']));
    assert.notEqual(hash, baseline.rootAttributes['agent_insight.skill.content_sha256']);
    const unpublished = await request(base + '/diagnosis/executions/' + candidate.executionId + '/trace-diagnosis/skills-analysis',
      { method: 'POST', status: 409, headers: { 'Idempotency-Key': randomUUID() }, body: { force: false } });
    assert.equal(unpublished.code, 'TRACE_DIAGNOSIS_SKILL_CONTENT_MISMATCH');
    return { taskId: candidate.taskId, traceId: candidate.id, output: candidate.output };
  });

  await stage('candidate-evaluation', async () => {
    secondExperiment = await evaluate(candidate, 'candidate');
    assert.deepEqual(secondExperiment.result.evaluator, firstExperiment.result.evaluator);
    return secondExperiment;
  });

  await stage('persistence', async () => {
    const loaded = await request(optimizationPath + '/skills/' + name + '/versions/1?includeFiles=true');
    assert.deepEqual(loaded.fileContents, baseFiles);
    assert.deepEqual(await request(base + '/observation/traces/' + baseline.id), baseline.detail);
    assert.deepEqual(await datasets(), datasetsBefore);
    assert.deepEqual(datasetWrites, []);
    assert.deepEqual(nativeSessions, [baseline.taskId, candidate.taskId]);
    assert.deepEqual(await observedNativeSessions(), [...nativeSessions].sort());
    for (const run of [firstExperiment, secondExperiment]) {
      await page.goto(origin + '/experiments/' + run.id);
      await page.getByText('任务完成度（无标准答案）', { exact: false }).first().waitFor();
      assert.deepEqual((await request(run.details)).results, [run.result]);
    }
    const stopServingMonaco = await serveMonaco(page);
    await page.goto(origin + '/diagnosis/runs/' + diagnosis.archivedRunId);
    await openOptimizationFromReport();
    await page.getByRole('button', {name: '优化记录 · 1', exact: true}).click();
    await page.getByRole('dialog').getByRole('button', {name: /追加同源四字段摘要/}).click();
    await page.waitForURL(url => url.pathname === skillPath && url.searchParams.get('task') === optimization.record.id);
    await verifyDraftDiff(ctx);
    await stopServingMonaco();
    assert.deepEqual((await request(optimization.recordsPath)).records, [optimization.record]);
    return { datasetsUnchanged: true, originalTraceUnchanged: true, runs: [firstExperiment.id, secondExperiment.id] };
  });

  await stage('unreviewed-execution-query', async () => {
    const path = base + '/diagnosis/executions';
    const direct = await request(path + '?' + new URLSearchParams({diagnosis: 'unreviewed', page: '1', limit: '10', scope: 'main', agentName: baseline.agentName}));
    assert.equal(direct.total, 1);
    assert.deepEqual(direct.items.map(row => row.executionId), [candidate.executionId]);
    const observationPath = base + '/observation/observation-data';
    const initialList = page.waitForResponse(response => {const url = new URL(response.url());return url.pathname === observationPath && url.searchParams.get('limit') === '10' && !url.searchParams.has('summary');});
    const initialCount = page.waitForResponse(response => {const url = new URL(response.url());return url.pathname === observationPath && url.searchParams.get('summary') === 'statistics';});
    await page.goto(origin + '/diagnosis?' + new URLSearchParams({agent: baseline.agentName}));
    await Promise.all([initialList, initialCount]);
    const outgoing = [];
    const watch = req => {const url = new URL(req.url());if (url.pathname === path || url.pathname === base + '/diagnosis/runs' || url.pathname === observationPath && !url.searchParams.has('facet')) outgoing.push(url.pathname);};
    page.on('request', watch);
    const filtered = page.waitForResponse(response => new URL(response.url()).pathname === path);
    await page.getByRole('combobox').filter({has: page.locator('option[value="unreviewed"]')}).selectOption('unreviewed');
    const response = await filtered;assert.equal(response.status(), 200, await response.text());
    const visible = await response.json();assert.equal(visible.total, 1);assert.deepEqual(visible.items.map(row => row.executionId), [candidate.executionId]);
    await page.getByRole('listitem').filter({hasText: candidate.executionId}).waitFor();
    assert.equal(await page.getByRole('listitem').filter({hasText: baseline.executionId}).count(), 0);
    page.off('request', watch);assert.deepEqual(outgoing, [path]);
    await evidence('004-unreviewed-pagination', {total: visible.total, requests: outgoing, excluded: baseline.executionId, visible: candidate.executionId});
    return {total: visible.total, pageRequests: outgoing.length, source: 'production database query'};
  });

  await stage('benchmark-artifact-diagnosis', async () => {
    const catalog = await request(datasetPath + '?limit=100');
    const entry = catalog.items.find(item => item.id.startsWith('benchmark-mock-'));
    assert.ok(entry, 'Core 004 must mount the Benchmark source fixture without mocking diagnosis');
    const fixture = await request(datasetPath + '/' + entry.id + '?revision=' + entry.revision);
    const {items: [target]} = await request('/v1/platform/execution-targets?' + new URLSearchParams({projectId: 'default', datasetId: fixture.id, revision: fixture.revision}));
    const selection = {clientId: target.clientId, agent: target.agents[0], model: target.models[0], platform: target.platform,
      concurrency: 1, timeoutSeconds: 300, caseIds: [fixture.cases[0].id]};
    const preparations = experimentPath + '/environment-preparations';
    const prepared = await request(preparations, {method: 'POST', status: 202, body: {requestId: randomUUID(), datasetId: fixture.id,
      mode: 'generate', datasetRevision: fixture.revision, datasetDigest: fixture.digest, ...selection}});
    const environment = await poll(() => request(preparations + '/' + prepared.taskId), value => value.state === 'ready', {timeoutMs: 30000});
    const experiment = await request(experimentPath, {method: 'POST', status: 201, headers: {'Idempotency-Key': randomUUID()}, body: {
      name: 'CORE-004 artifact-only Benchmark', plan: {mode: 'benchmark', dataset: {id: fixture.id, revision: fixture.revision, digest: fixture.digest},
        adapterKey: fixture.benchmark.adapterKey, evaluatorKey: fixture.benchmark.evaluatorKey,
        environment: {taskId: environment.taskId, contextDigest: environment.contextDigest}, ...selection}}});
    await request(experimentPath + '/' + experiment.id + '/runs', {method: 'POST', status: 202, headers: {'Idempotency-Key': randomUUID()}});
    const benchmarkReport = await poll(() => request(base + '/evaluation/benchmark/experiments/' + experiment.id),
      value => value.cases?.[0]?.evaluation?.status === 'completed' || value.progress?.coverageRate === 100, {timeoutMs: 30000});
    const item = benchmarkReport.cases[0];
    assert.ok(item.evaluation?.evaluationId && item.submissions.length);
    assert.ok(!item.execution.traceId, 'The acceptance Case must have no Trace');
    const experimentHref = '/experiments/' + experiment.id;
    const caseHref = experimentHref + '/cases/' + encodeURIComponent(item.caseId);
    const path = base + '/diagnosis/experiments/' + experiment.id + '/cases/' + item.caseId + '/diagnoses';
    const previewed = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().postDataJSON()?.preview === true);
    await page.goto(origin + experimentHref);
    await page.getByRole('row').filter({hasText: item.externalCaseId ?? item.caseId}).getByRole('link', {name: '详情', exact: true}).click();
    await page.waitForURL(url => url.pathname === caseHref);
    await page.getByRole('link', {name: '返回实验详情', exact: true}).waitFor();
    const previewResponse = await previewed;
    assert.equal(previewResponse.status(), 200, await previewResponse.text());
    const preview = await previewResponse.json();
    assert.equal(preview.capability.available, true, JSON.stringify(preview));
    assert.ok(!preview.snapshot.traceId && preview.snapshot.artifacts.length);
    const started = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().postDataJSON()?.background === true);
    await page.getByRole('button', {name: '开始诊断', exact: true}).click();
    const accepted = await started;
    assert.equal(accepted.status(), 202, await accepted.text());
    const {id} = await accepted.json();
    const report = await poll(() => request(base + '/diagnosis/runs/' + id), value => ['completed','failed','cancelled'].includes(value.state), {timeoutMs: 60000});
    assert.equal(report.state, 'completed', JSON.stringify(report.failure));
    assert.equal(report.analyzer.key, 'artifact-diagnosis');
    assert.equal(report.protocol.binding.descriptor.report.renderer, 'generic');
    assert.equal(report.evidence[0].kind, 'artifacts');
    assert.equal(report.capabilities.skillOptimization.available, false);
    await page.waitForURL(url => url.pathname === '/diagnosis/runs/' + id);
    await page.getByRole('tab', {name: '诊断报告', exact: true}).click();
    await page.getByText('产物证据复核完成', {exact: true}).waitFor();
    assert.equal(await page.getByRole('link', {name: /前往 Skill 优化/}).count(), 0);
    await page.getByText('未提供执行 Trace。本报告仅依据已保存的产物内容和评分证据，无法还原执行过程或确认隐藏的过程原因。', {exact: true}).waitFor();
    await page.reload();
    await page.getByRole('tab', {name: '诊断报告', exact: true}).click();
    await page.getByText('产物证据复核完成', {exact: true}).waitFor();
    await page.getByRole('link', {name: '← 返回', exact: true}).click();
    await page.waitForURL(url => url.pathname === caseHref);
    await page.reload();
    await page.locator('summary').filter({hasText: '历史诊断'}).click();
    await page.getByRole('link', {name: /用例诊断/}).first().click();
    await page.waitForURL(url => url.pathname === '/diagnosis/runs/' + id);
    await page.getByRole('tab', {name: '诊断报告', exact: true}).click();
    await page.getByText('产物证据复核完成', {exact: true}).waitFor();
    if (process.env.CORE_E2E_ARTIFACTS) await page.screenshot({path: join(process.env.CORE_E2E_ARTIFACTS, 'benchmark-artifact-report.png'), fullPage: true});
    await evidence('004-benchmark-artifact-diagnosis', {caseHref, preview, report});
    return {experimentId: experiment.id, caseId: item.caseId, diagnosisId: id, traceRequired: false, persisted: true};
  });

}
