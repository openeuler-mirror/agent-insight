import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const base = '/v1/projects/default';
const datasetPath = base + '/evaluation/datasets';
const experimentPath = base + '/evaluation/experiments';
const optimizationPath = base + '/optimization';
const evaluator = { key: 'preset-task-completion-no-ref', version: '1.0.0' };
const facts = { total_lines: 2000, root_ssh_failures: 351, top_source: '150.183.249.110', top_source_failures: 80 };
const fixtureHash = '6d50cefa82380651f910df35fda0995a237a3c788b7b2e3d2d37e51fb9debca9';
const projectFile = new URL('../support/core-e2e/messages', import.meta.url);
const scriptFile = new URL('../support/core-e2e/004/analyze_logs.py', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const text = value => typeof value === 'string' ? value : JSON.stringify(value ?? '');
const toolName = span => span.attributes['gen_ai.tool.name'];
const scriptTool = span => toolName(span) === 'shell';
const terminal = row => row.status === 'done' || row.status === 'failed' || row.status === 'skipped';
const skillBody = markdown => markdown.replace(/^---\s*\n[\s\S]*?\n---/, '').trim();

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
    '逐项核对报告与脚本 JSON 一致。', '',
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

  await copyFile(projectFile, logFile);
  const log = await readFile(logFile, 'utf8');
  assert.equal(sha(log), fixtureHash);
  const knownEvidence = log.split('\n').find(line =>
    line.includes('authentication failure;') && line.includes('user=root') && line.includes('rhost=' + facts.top_source))?.trimEnd();
  assert.ok(knownEvidence);

  ctx.setModelHandler(input => {
    const messages = input.messages ?? [];
    const promptText = messages.map(message => text(message.content)).join('\n');
    const toolEvidence = messages.filter(message => message.role === 'tool').map(message => text(message.content));
    if (promptText.includes('Agent Debug evidence review')) {
      assert.ok(promptText.includes(baseline.toolSpanId), 'Diagnosis model must receive the real tool evidence anchor');
      return { content: JSON.stringify({ findings: [{ spanId: baseline.toolSpanId, severity: 'low',
        summary: '脚本已打印原始证据，可以同时保留便于外部核对的 JSON 摘要。',
        guidance: '在原有结论之后追加同源四字段摘要。' }] }) };
    }
    if (promptText.includes('Compare the exact Skill below with archived Trace observations')) {
      assert.ok(promptText.includes(baseline.toolSpanId), 'Skill review must cite the actual analysis script span');
      assert.ok(promptText.includes(baseFiles['SKILL.md']), 'Skill review must receive the exact uploaded version');
      return { content: JSON.stringify({ summary: '读取统计脚本输出并核对原始日志证据。',
        steps: [{ actionContent: '运行统计脚本', coverage: 'covered', guidance: '保留原始脚本证据', spanId: baseline.toolSpanId },
          { actionContent: '核对统计和原始证据后回答', coverage: 'covered', guidance: '保留脚本证据引用', spanId: baseline.rootSpanId },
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
    if (promptText.includes('Prepare an edited Agent Skill for the requested change')) {
      const data = JSON.parse(promptText.split('\n').find(line => line.startsWith('{"files":')));
      assert.deepEqual(data.files, baseFiles);
      assert.ok(data.feedback.includes('E2E-SUMMARY') && data.feedback.includes(diagnosis.archivedRunId));
      return { content: JSON.stringify({ summary: '追加同源四字段摘要', files: changedFiles, appliedPlanItemIds: [] }) };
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
    const models = await request(base + '/evaluation/settings', { method: 'POST', body: {
      action: 'saveModel', config: { provider: 'custom', name: 'Trace-only fixture', model: 'fixture-model',
        protocol: 'openai-compatible', baseUrl: ctx.modelOrigin + '/v1', apiKey: 'fixture-only', testTimeoutMs: 15000 },
    } });
    const id = models.configs.find(row => row.name === 'Trace-only fixture')?.id;
    assert.ok(id);
    await request(base + '/evaluation/settings', { method: 'POST', body: { action: 'activateModel', configId: id } });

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

  async function observedTraceIds() {
    const { items } = await request(base + '/observation/observation-data?' + new URLSearchParams({ query: name, limit: '20' }));
    return items.map(row => row.taskId).sort();
  }

  async function evaluate(trace, label) {
    const oldNativeRuns = await observedTraceIds();
    assert.ok(oldNativeRuns.includes(trace.taskId));
    await page.goto(origin + '/experiments/new');
    await page.locator('input[name=name]').fill(name + '-' + label);
    const agentSelector = page.locator('select').filter({ has: page.locator('option[value="' + trace.agentName + '"]') });
    await agentSelector.selectOption(trace.agentName);
    await page.getByRole('button', { name: /下一步.*Trace 来源/ }).click();
    const selection = page.getByRole('row').filter({ has: page.locator('td[title="' + trace.taskId + '"]') }).getByRole('checkbox');
    await selection.click();
    await poll(() => selection.isChecked(), Boolean);
    await page.getByRole('button', { name: /下一步.*预期答案/ }).click();
    await page.getByRole('button', { name: /下一步.*评估器与执行/ }).click();
    await page.getByRole('searchbox', { name: '搜索评估器名称或描述' }).fill('任务完成度（无标准答案）');
    await page.getByText('任务完成度（无标准答案）', { exact: true }).click();
    const saved = page.waitForResponse(response =>
      new URL(response.url()).pathname === experimentPath && response.request().method() === 'POST');
    await page.getByRole('button', { name: '启动实验', exact: true }).click();
    const response = await saved;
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
    assert.deepEqual(await observedTraceIds(), oldNativeRuns, 'A score-only experiment must not launch another native execution');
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

  await stage('diagnosis', async () => {
    await page.goto(origin + '/trace/' + baseline.id);
    await page.getByRole('button', { name: '执行证据', exact: true }).click();
    await page.getByRole('button', { name: 'Agent 调试', exact: true }).click();
    const path = base + '/diagnosis/executions/' + baseline.executionId + '/agent-debug';
    const accepted = page.waitForResponse(response =>
      new URL(response.url()).pathname === path && response.request().method() === 'POST');
    await page.getByRole('button', { name: '启动智能诊断', exact: true }).click();
    const response = await accepted;
    assert.equal(response.status(), 202, await response.text());
    const job = await response.json();
    diagnosis = await poll(() => request(path), value => value.row && terminal(value.row), { timeoutMs: 30000 });
    assert.equal(diagnosis.row.id, job.row.id);
    assert.equal(diagnosis.row.status, 'done', JSON.stringify(diagnosis.row));
    assert.ok(diagnosis.report.stepRecords.some(step => step.spanId === baseline.toolSpanId));
    assert.ok(diagnosis.report.findings.some(finding => finding.supplementalEvidence?.some(item =>
      item.anchors.some(anchor => anchor.spanId === baseline.toolSpanId))),
      'Diagnostic finding must cite the actual archived script span');
    await page.getByText('脚本已打印原始证据，可以同时保留便于外部核对的 JSON 摘要。', { exact: true }).first().waitFor();
    const imported = page.waitForResponse(response => new URL(response.url()).pathname === base + '/diagnosis/runs/from-trace' &&
      response.request().method() === 'POST');
    await page.getByRole('button', { name: '将当前诊断发现用于 Skill 优化', exact: true }).click();
    const importedResponse = await imported;
    assert.equal(importedResponse.status(), 201, await importedResponse.text());
    const { runId } = await importedResponse.json();
    await page.waitForURL(url => url.pathname === '/diagnosis-runs/' + runId);
    const archived = await request(base + '/diagnosis/runs/' + runId);
    assert.equal(archived.state, 'completed');
    assert.deepEqual(archived.debugReport, diagnosis.report);
    assert.deepEqual(archived.evidence.map(item => item.traceId), [baseline.id]);
    diagnosis.archivedRunId = runId;
    diagnosis.archivedSkills = archived.skills;
    await evidence('004-diagnosis', diagnosis);
    return { job: diagnosis.row.id, runId, originalTraceId: baseline.id, anchor: baseline.toolSpanId };
  });

  await stage('formal-skill-binding', async () => {
    const attrs = baseline.rootAttributes;
    const version = Number(attrs['skill.version']);
    assert.equal(attrs['skill.name'], name);
    assert.equal(version, skill.version);
    assert.equal(attrs['agent_insight.skill.content_sha256'], sha(baseFiles['SKILL.md']));
    const path = base + '/diagnosis/executions/' + baseline.executionId + '/agent-debug/skills-analysis';
    assert.match(skill.digest, /^sha256:[0-9a-f]{64}$/);
    assert.ok(diagnosis.archivedSkills?.some(value => value.name === name && value.version === skill.version && value.digest === skill.digest));
    const verification = await poll(() => request(path), value => value.row && terminal(value.row), { timeoutMs: 30000 });
    assert.equal(verification.row.status, 'done', JSON.stringify(verification.row));
    const steps = verification.skillsAnalysis.keyActionResults;
    assert.deepEqual(steps.map(step => step.coverage), ['covered', 'covered', 'not_applicable']);
    assert.ok(steps[0].traceComparisonAnalysis.includes(baseline.toolSpanId));
    assert.ok(steps[1].traceComparisonAnalysis.includes(baseline.rootSpanId));
    await evidence('004-skill-verification', verification);
    return { traceId: baseline.id, version, verification: verification.row.id, coverage: steps.map(step => step.coverage) };
  });

  let optimization;
  await stage('optimization', async () => {
    await page.goto(origin + '/skill-opt/' + name + '/1');
    await page.getByRole('button', { name: '新建优化会话', exact: true }).click();
    const feedback = '保持所有现有文件和事实，保持 scripts/analyze_logs.py 逐字不变。只在 SKILL.md 末尾追加同源四字段 E2E-SUMMARY。' +
      ' 来源 Trace ' + baseline.id + '，实验 ' + firstExperiment.id + '，诊断 ' + diagnosis.archivedRunId + '。不创建数据集。';
    await page.getByLabel('优化要求', { exact: true }).fill(feedback);
    const posted = page.waitForResponse(response =>
      new URL(response.url()).pathname === optimizationPath + '/skill-opt/chat' && response.request().method() === 'POST');
    await page.getByRole('button', { name: '提交优化', exact: true }).click();
    const response = await posted;
    assert.equal(response.status(), 200, await response.text());
    const { threadId, baseVersion, userFeedback } = response.request().postDataJSON();
    assert.equal(baseVersion, 1);
    assert.equal(userFeedback, feedback);
    const events = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    const draft = events.find(event => event.mode === 'done')?.payload?.draft;
    assert.ok(draft);
    assert.deepEqual(draft.files, changedFiles);
    assert.deepEqual(draft.verification.missingReferences, []);
    assert.equal(draft.verification.blockingFindings, 0);
    const sessionPath = optimizationPath + '/skill-opt/sessions/' + threadId;
    const { session } = await poll(() => request(sessionPath), result => result.session?.iterations?.length === 1, { timeoutMs: 30000 });
    assert.deepEqual(session.iterations[0].files, draft.files);
    await evidence('004-optimization-draft', draft);
    optimization = { threadId, draft, sessionPath };
    return { threadId, files: Object.keys(draft.files), changes: sha(draft.files['SKILL.md']) };
  });

  await stage('candidate-run', async () => {
    candidate = await nativeRun('candidate', optimization.draft.files, true);
    assert.notEqual(candidate.taskId, baseline.taskId);
    assert.notEqual(candidate.id, baseline.id);
    const hash = candidate.rootAttributes['agent_insight.skill.content_sha256'];
    assert.equal(hash, sha(optimization.draft.files['SKILL.md']));
    assert.notEqual(hash, baseline.rootAttributes['agent_insight.skill.content_sha256']);
    const unpublished = await request(base + '/diagnosis/executions/' + candidate.executionId + '/agent-debug/skills-analysis',
      { method: 'POST', status: 409, headers: { 'Idempotency-Key': randomUUID() }, body: { force: false } });
    assert.equal(unpublished.code, 'AGENT_DEBUG_SKILL_CONTENT_MISMATCH');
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
    assert.deepEqual(await observedTraceIds(), [...nativeSessions].sort());
    for (const run of [firstExperiment, secondExperiment]) {
      await page.goto(origin + '/experiments/' + run.id);
      await page.getByText('任务完成度（无标准答案）', { exact: false }).first().waitFor();
      assert.deepEqual((await request(run.details)).results, [run.result]);
    }
    await page.goto(origin + '/skill-opt/' + name + '/1?' + new URLSearchParams({ sessionId: optimization.threadId }));
    await page.getByText('草稿历史', { exact: true }).waitFor();
    await page.getByText('追加同源四字段摘要', { exact: true }).first().waitFor();
    const loadedSession = await request(optimization.sessionPath);
    assert.deepEqual(loadedSession.session.iterations[0].files, changedFiles);
    return { datasetsUnchanged: true, originalTraceUnchanged: true, runs: [firstExperiment.id, secondExperiment.id] };
  });
}
