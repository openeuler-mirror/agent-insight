import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Module from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { countFaultCategories, latestRunsByTrace, modePath, publishedFindings, reusableTraceRunId, summarizeCandidates, type Candidate, type Finding, type RunSummary } from '../src/lib/diagnosis/presentation';
import { optimizationFindings } from '../src/lib/diagnosis/optimization';
import { contentHash } from '../src/lib/diagnosis/contracts';

test('diagnosis home and run links open the current workspace', async (t) => {
  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const originalLoad = loader._load;
  t.mock.method(loader, '_load', function (id: string, ...args: unknown[]) {
    return id === './Activity.module.css' ? {} : originalLoad.call(loader, id, ...args);
  });
  const { default: currentPage } = await import('@/app/(main)/agent-debug/page');
  const { AgentDebugOverview } = await import('@/app/(main)/agent-debug/AgentDebugOverview');
  const { AgentDebugWorkspace } = await import('@/app/(main)/agent-debug/AgentDebugWorkspace');
  const current = await currentPage({ searchParams: Promise.resolve({}) });
  assert.equal(current.type, AgentDebugOverview);
  for (const searchParams of [{ runId: 'run', executionId: 'execution' }, { taskId: 'task' }, { executionId: 'execution' }, { agent: 'agent' }]) {
    assert.equal((await currentPage({ searchParams: Promise.resolve(searchParams) })).type, AgentDebugWorkspace);
  }
});

test('a trace diagnosis opens the newest usable full-trace run', () => {
  const published = { runId: 'published', status: 'done', anchors: [], ready: ['output'] } as const;
  const running = { ...published, runId: 'running', status: 'running', ready: [] } as const;
  const unavailable = [
    { ...published, runId: 'targeted', anchors: [1] },
    { ...published, runId: 'evaluation', evaluation: { caseId: 'case' } },
    { ...published, runId: 'failed', status: 'failed' },
    { ...published, runId: 'missing-report', ready: [] },
  ] as const;
  assert.equal(reusableTraceRunId([...unavailable, running, published]), 'running');
  assert.equal(reusableTraceRunId([...unavailable, published]), 'published');
  assert.equal(reusableTraceRunId(unavailable), undefined);
});

test('diagnosis runs persist in their Core actor scope and expired runs can be removed', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'agent-debug-core-runs-'));
  const agentWorkspaces = path.join(home, 'agent-workspaces');
  const savedEnv = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (/^(DEFAULT_MODEL_|GENERAL_AGENT_(API_KEY|PROVIDER_BASE_URL)$|OPENCODE_(API_KEY|PROVIDER_BASE_URL|PROVIDER_HEADERS)$|DEEPSEEK_API_KEY$)/.test(key)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, {
    AGENT_INSIGHT_HOME: home, GENERAL_AGENT_WORKSPACE_ROOT: agentWorkspaces,
    AGENT_INSIGHT_STORAGE_CORE_URL: 'http://127.0.0.1:49045',
    AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE: path.join(home, 'controller'),
  });
  writeFileSync(path.join(home, 'controller'), 'b'.repeat(64), { mode: 0o600 });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
    rmSync(home, { recursive: true, force: true });
  });
  const { metadataFile, runDirectory } = await import('@/lib/diagnosis/storage');
  const { GET, POST } = await import('@/app/api/agent-debug/runs/route');
  const username = 'agent-debug-owner';
  const principal = 'principal-1';
  const executionId = 'agent-debug-storage-trace';
  const otherTrace = 'other-trace';
  const runId = randomUUID();
  const timestamp = '2026-11-28T00:00:00.000Z';
  const interactions = [{ role: 'assistant', content: 'model evidence' }];
  let configured = false;
  type FixtureRun = { id: string; status: string; generator: string; snapshot: object; experiment_id: string; case_id: string; report: object | null; createdAt: string };
  let evaluationRun: FixtureRun | undefined;
  const evaluationId = randomUUID();
  const boundInput = 'd'.repeat(64);
  const handle = { diagnosis_id: evaluationId, attempt_id: 'fixture-attempt', fence: '1', lease_owner: 'fixture-worker' };
  let bundleHash: string | undefined;
  const diagnosisActions: string[] = [];
  const snapshot = {
    schemaVersion: 1, execution: { id: executionId, taskId: executionId, user: username, framework: 'qoder' },
    experiment: { id: 'fixture-exp', name: 'Fixture', config: {}, evaluatorConfigs: {} },
    case: { id: 'fixture-case', input: 'task', referenceOutput: 'gold', actualOutput: 'actual' },
    traceHash: 'c'.repeat(64), skills: [], attempt: null, results: [{ id: 'fixture-result', status: 'done', score: 80 }],
    interactions,
  };
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const workspace = url.searchParams.get('workspace_id') ?? 'workspace-a';
    if (url.pathname === '/v1/auth/me') return Response.json({
      principal_id: principal, username, workspace_id: 'workspace-a',
      workspaces: ['workspace-a', 'workspace-b'].map(workspace_id => ({ workspace_id })),
    });
    if (url.pathname === '/v1/compat/observe/evidence') {
      const id = url.searchParams.get('executionId') ?? url.searchParams.get('taskId');
      if (id !== executionId && id !== otherTrace) return Response.json({}, { status: 404 });
      return Response.json({ value: {
        format: 'agent-insight.trace-execution', version: 1, captured_at: timestamp, snapshot_hash: 'a'.repeat(64),
        manifest: { workspace_id: workspace, trace_id: id }, execution: { id, taskId: id, user: username, framework: 'qoder', timestamp },
      } });
    }
    if (url.pathname === '/v1/compat/observe/traces/export') return Response.json({ value: {
      format: 'agent-insight.trace-bundle', version: 1, exportedAt: timestamp, rootExecutionId: executionId,
      executions: [{ execution: { id: executionId, user: username, taskId: executionId, timestamp, framework: 'qoder',
        skills: [], invokedSkills: [], observedAgents: [], isSubagent: false },
      session: { taskId: executionId, startTime: timestamp, endTime: timestamp, interactions } }],
    } });
    const body = JSON.parse(String(init?.body || '{}'));
    if (url.pathname === '/v1/compat/diagnosis-runs') {
      diagnosisActions.push(body.action);
      let value: unknown;
      switch (body.action) {
        case 'list': value = evaluationRun ? [evaluationRun] : []; break;
        case 'lookup_submission': value = evaluationRun ? { found: true, result: evaluationRun } : { found: false }; break;
        case 'read':
          if (!evaluationRun || workspace !== 'workspace-a' || evaluationRun.id !== body.diagnosis_id) return Response.json({}, { status: 404 });
          value = evaluationRun;
          break;
        case 'preview':
          assert.equal(body.generator, 'agent-debug-diagnosis:report');
          value = { snapshot, input_hash: body.bundle_hash ? boundInput : 'e'.repeat(64) };
          break;
        case 'submit':
          assert.equal(body.expected_input_hash, boundInput);
          assert.match(body.bundle_hash, /^[0-9a-f]{64}$/);
          bundleHash = body.bundle_hash;
          evaluationRun = { id: evaluationId, status: 'queued', generator: body.generator, snapshot, report: null,
            createdAt: timestamp, experiment_id: 'fixture-exp', case_id: 'fixture-case' };
          value = evaluationRun;
          break;
        case 'claim':
          assert.equal(body.diagnosis_id, evaluationId);
          assert.ok(new Headers(init?.headers).has('x-storage-controller-proof'));
          evaluationRun!.status = 'running';
          value = handle;
          break;
        case 'load_work':
          assert.equal(body.fence, handle.fence);
          value = { runplan: { config: { bundle_hash: bundleHash, model_selection: null } } };
          break;
        case 'complete':
          assert.equal(body.fence, handle.fence);
          assert.equal(body.report.schema, 'agent-debug');
          assert.deepEqual(body.report.artifacts.output, []);
          evaluationRun!.status = 'done';
          evaluationRun!.report = body.report;
          value = evaluationRun;
          break;
        case 'fail': assert.fail('Diagnosis failed: ' + body.error_message); break;
        default: assert.fail('Unexpected diagnosis action: ' + body.action);
      }
      return Response.json({ value });
    }
    if (url.pathname === '/v1/compat/observe/agent-traces') {
      assert.deepEqual(body.context, { diagnosis_run_id: evaluationId, diagnosis_attempt_id: handle.attempt_id,
        diagnosis_fence: handle.fence, diagnosis_lease_owner: handle.lease_owner });
      return Response.json({ value: { state: 'indexed', task_id: body.record.task_id } });
    }
    if (url.pathname === '/v1/compat/platform-control' && body.kind === 'skill') {
      return Response.json({ value: { rows: [], scope_revision: '0' } });
    }
    if (url.pathname === '/v1/compat/platform-control' && body.kind === 'userSettings') {
      const settingsJson = JSON.stringify({ activeConfigId: 'fixture', configs: [
        { id: 'fixture', name: 'Fixture', model: 'test-model', baseUrl: 'http://127.0.0.1:9/v1' },
      ] });
      return Response.json({ value: { scope_revision: '0', rows: configured ? [
        { record_id: 'settings', revision: '1', owner_principal_id: principal, data: { id: 'settings', user: username, settingsJson } },
      ] : [] } });
    }
    assert.fail('Unexpected Core fixture request ' + url.pathname);
  });
  function request(query: string, body?: unknown, workspace = 'workspace-a') {
    return new Request('http://localhost/api/agent-debug/runs?' + new URLSearchParams({ workspace_id: workspace }) + '&' + query,
      { headers: { authorization: 'Bearer api_' + 'a'.repeat(43) }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
  }
  const list = (query: string, workspace?: string) => GET(request(query, undefined, workspace));
  const post = (query: string, body: unknown) => POST(request(query, body));
  assert.deepEqual(await (await list('list=1')).json(), []);
  const traceTarget = await list('taskId=' + otherTrace);
  assert.equal(traceTarget.status, 200);
  assert.equal((await traceTarget.json()).executionId, otherTrace);
  assert.deepEqual(await (await list('executionId=' + otherTrace)).json(), []);
  const noModel = await post('', { executionId, runId });
  assert.equal(noModel.status, 409, await noModel.clone().text());
  assert.equal((await noModel.json()).code, 'DIAGNOSIS_MODEL_REQUIRED');
  assert.deepEqual(await (await list('executionId=' + executionId)).json(), []);
  configured = true;
  const retries = await Promise.all([
    post('', { executionId, anchors: [100], runId }), post('', { executionId, anchors: [100], runId }),
  ]);
  for (const response of retries) {
    assert.equal(response.status, 202, await response.clone().text());
    assert.equal((await response.json()).runId, runId);
  }
  let status;
  for (let i = 0; i < 200; i++) {
    status = await (await list('runId=' + runId)).json();
    if (status.status === 'failed') break;
    await setTimeout(25);
  }
  assert.match(status.error, /步序超出/);
  const storageOwner = contentHash(['workspace-a', principal, username]);
  const persistentDir = runDirectory(storageOwner, runId);
  assert.ok(persistentDir.startsWith(path.join(home, 'data', 'agent-debug') + path.sep));
  process.env.GENERAL_AGENT_WORKSPACE_ROOT = path.join(home, 'replacement-workspaces');
  const diagnosisRows: RunSummary[] = await (await list('list=1')).json();
  assert.deepEqual(diagnosisRows.map(row => [row.executionId, row.runId]), [[executionId, runId]]);
  assert.equal(diagnosisRows[0].trace?.platform, 'qoder');
  assert.deepEqual(await (await list('list=1', 'workspace-b')).json(), []);
  assert.notEqual((await list('runId=' + runId, 'workspace-b')).status, 200);
  assert.equal((await (await list('runId=' + runId + '&artifact=trajectory')).json()).events[0].output, 'model evidence');
  for (const artifact of ['report', 'notes']) {
    const response = await list('runId=' + runId + '&artifact=' + artifact);
    assert.notEqual(response.status, 200);
    assert.match(await response.text(), /未知产物/);
  }
  const tree = await (await list('runId=' + runId + '&tree=1')).json();
  assert.equal(tree.executionId, executionId);
  assert.equal(tree.interactions[0].content, 'model evidence');
  const portrait = await (await list('runId=' + runId + '&portrait=1')).json();
  assert.equal(portrait.userInteractions, 0);

  process.env.GENERAL_AGENT_WORKSPACE_ROOT = agentWorkspaces;
  const orphanId = randomUUID();
  const orphanDir = runDirectory(storageOwner, orphanId);
  const orphanMetadata = metadataFile(orphanDir);
  mkdirSync(orphanDir, { recursive: true });
  mkdirSync(path.dirname(orphanMetadata), { recursive: true });
  const state = { runId: orphanId, executionId, rootId: executionId, status: 'running',
    leaseUntil: Date.now() + 90_000, anchors: [], createdAt: new Date(0).toISOString() };
  writeFileSync(orphanMetadata, JSON.stringify(state));
  const first = { candidate_id: '0:tool.exec_error', step_index: 0, fm_id: 'tool.exec_error', level: '中', note: 'tool failure' };
  writeFileSync(path.join(orphanDir, 'scan.json'), JSON.stringify([first]));
  writeFileSync(path.join(orphanDir, 'candidates.json'), JSON.stringify([{ ...first, confirmed: true }]));
  assert.deepEqual((await (await list('runId=' + orphanId)).json()).candidateProgress, [
    { candidateId: first.candidate_id, confirmed: true },
  ]);
  assert.equal((await post('action=delete-history', { runIds: [orphanId] })).status, 409);
  writeFileSync(orphanMetadata, JSON.stringify({ ...state, leaseUntil: Date.now() - 1 }));
  assert.equal((await (await list('runId=' + orphanId)).json()).status, 'failed');
  assert.deepEqual(await (await post('action=delete-history', { runIds: [orphanId] })).json(), { deletedRunIds: [orphanId] });

  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const originalLoad = loader._load;
  t.mock.method(loader, '_load', function (id: string, ...args: unknown[]) {
    if (id === './runner' && String((args[0] as { filename?: string })?.filename).endsWith('/engine/general-agent/index.ts')) return { runGeneralAgent: async (input: {
      trustedWorkspaceDir: string; recordCoreTrace: (payload: unknown) => Promise<void>;
    }) => {
      writeFileSync(path.join(input.trustedWorkspaceDir, 'candidates.json'), '[]');
      const scan = spawnSync('python3', ['scripts/diagnosis_stage.py', 'scan', '--require-disposition'], {
        cwd: input.trustedWorkspaceDir, encoding: 'utf8',
      });
      assert.equal(scan.status, 0, scan.stderr);
      await input.recordCoreTrace({ record: { task_id: 'audit-fixture' }, rawMessages: [] });
      return { sessionId: 'audit-fixture' };
    } };
    return originalLoad.call(loader, id, ...args);
  });
  const { POST: casePost } = await import('@/app/api/experiments/[id]/cases/[caseId]/diagnoses/route');
  const caseContext = { params: Promise.resolve({ id: 'fixture-exp', caseId: 'fixture-case' }) };
  const previewResponse = await casePost(request('', { resultIds: ['fixture-result'], preview: true }), caseContext);
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  assert.equal((await previewResponse.json()).inputHash, boundInput);
  const confirm = { resultIds: ['fixture-result'], requestKey: 'fixture', expectedInputHash: boundInput };
  const started = await casePost(request('', confirm), caseContext);
  assert.equal(started.status, 200, await started.clone().text());
  assert.equal((await started.json()).runId, evaluationId);
  for (let i = 0; i < 200; i++) {
    const result = await (await list('runId=' + evaluationId)).json();
    if (result.status === 'failed') assert.fail(result.error);
    if (result.status === 'done') break;
    await setTimeout(25);
  }
  assert.equal(evaluationRun?.status, 'done');
  assert.deepEqual(diagnosisActions.filter(action => ['submit', 'claim', 'load_work', 'complete'].includes(action)),
    ['submit', 'claim', 'load_work', 'complete']);
  assert.equal((await (await casePost(request('', confirm), caseContext)).json()).runId, evaluationId);
  const evaluationDir = runDirectory(storageOwner, evaluationId);
  rmSync(evaluationDir, { recursive: true, force: true });
  rmSync(metadataFile(evaluationDir));
  const coreDetail = await (await list('runId=' + evaluationId)).json();
  assert.equal(coreDetail.auditTraceTaskId, 'audit-fixture');
  assert.equal(coreDetail.status, 'done');
  assert.deepEqual(await (await list('runId=' + evaluationId + '&artifact=output')).json(), []);
  assert.equal((await list('runId=' + evaluationId + '&tree=1')).status, 200);
  assert.equal((await list('runId=' + evaluationId, 'workspace-b')).status, 404);

});

test('a manifestation can expose multiple published findings', () => {
  const point = { step_index: 0, event_id: 'e0', note: 'confirmed' };
  const f = { fm_type: 'custom.one', development: { manifestation: point, root_cause: point } } as Finding;
  const another = { ...f, fm_type: 'custom.two' };
  assert.deepEqual(publishedFindings([{ step_index: 0, fm_list: [f, another] }]), [
    { step: 0, f }, { step: 0, f: another },
  ]);
  const legacy = { ...f, development: [{ ...point, kind: 'manifestation' }, { ...point, kind: 'root_cause' }] };
  assert.deepEqual(publishedFindings([{ step_index: 0, fm_list: [legacy] }])[0].f.development,
    { manifestation: point, root_cause: point, additional_points: [] });
});

test('Skill optimization retains the confirmed root and excludes external tool failures', () => {
  const finding: Finding = {
    name: 'Skipped verification', fm_type: 'exec.shortcut', level: '中', confidence: '高', lifecycle: 'active', silent: true,
    development: {
      root_cause: { step_index: 0, event_id: 'e0', note: 'reported before checking' },
      manifestation: { step_index: 0, event_id: 'e0', note: 'no check' },
    },
    evidence: [{ event_id: 'e0', quote: 'claimed done' }],
    fix: { actions: [{ dimension: 'skill', action: 'check results' }, { dimension: 'harness', action: 'block unverified completion' }],
      verification: 'compare with requirements' },
  };
  const result = optimizationFindings({
    trajectory: { goal: 'Verify', events: [{ step_index: 0, event_id: 'e0', agent_name: 'agent', event_type: 'agent.step', status: 'success' }] },
    output: [{ step_index: 0, fm_list: [finding, { ...finding, fm_type: 'tool.exec_error' },
      { ...finding, fm_type: 'tool.noise', development: { ...finding.development, root_cause: null } },
      { ...finding, fm_type: 'exec.logic_error', fix: { ...finding.fix, actions: [finding.fix.actions[1]] } }] }],
  });
  assert.equal(result.eligibility['0:exec.shortcut'], null);
  assert.match(result.eligibility['0:tool.exec_error']!, /外部工具/);
  assert.equal(result.eligibility['0:tool.noise'], '缺少可追溯的根因证据');
  assert.equal(result.findings.find(item => item.id === '0:tool.noise')?.rootStep, null);
  assert.equal(result.eligibility['0:exec.logic_error'], '没有 Skill 修复建议');
  assert.equal(result.findings[0].correctionGuidance, 'check results\ncompare with requirements');
  assert.equal(result.findings[0].confidence, '高');
  assert.equal(result.findings[0].rootStep, 0);
  assert.match(result.findings[0].evidence, /\[步骤 0\] claimed done/);
});

test('candidate analysis keeps initial suspicion and uses available review outcomes before publication', () => {
  const scan = [
    { candidate_id: 'a', step_index: 0, fm_id: 'tool.exec_error', level: '低', note: 'tool failure' },
    { candidate_id: 'b', step_index: 9, fm_id: 'judge.progress_error', level: '高', note: 'unsupported conclusion' },
    { candidate_id: 'c', step_index: 3, fm_id: 'judge.progress_error', level: '中', note: 'earlier suspicion' },
  ];
  const review: Candidate[] = [
    { ...scan[0], confirmed: true, disposition: { status: 'repaired' } },
    { ...scan[1], level: '低', confirmed: true, disposition: { status: 'reported' } },
    { ...scan[2], confirmed: false, disposition: { status: 'excluded' } },
  ];
  const findings = [{ step: 9, f: { fm_type: 'judge.progress_error' } }];
  assert.deepEqual(summarizeCandidates(scan, undefined, [], false).map(row => [row.id, row.group]), [
    ['b', 'pending'], ['c', 'pending'], ['a', 'pending'],
  ]);
  assert.deepEqual(summarizeCandidates(scan, [review[1]], [], false).map(row => [row.id, row.group, row.findingIndex]), [
    ['b', 'confirmed', undefined], ['c', 'pending', undefined], ['a', 'pending', undefined],
  ]);
  assert.deepEqual(summarizeCandidates(scan, review, [], false).map(row => [row.id, row.group]), [
    ['b', 'confirmed'], ['c', 'excluded'], ['a', 'excluded'],
  ]);
  assert.deepEqual(summarizeCandidates(scan, review, findings, true).map(row => [row.id, row.suspicion, row.group, row.findingIndex]), [
    ['b', '高', 'confirmed', 0], ['c', '中', 'excluded', undefined], ['a', '低', 'excluded', undefined],
  ]);
});

test('candidate overview counts suspect instances until publication and then charts only confirmed faults', async () => {
  const { CandidateAnalysis } = await import('@/app/(main)/agent-debug/CandidateAnalysis');
  const names = { 'tool.exec_error': '工具执行错误', 'judge.progress_error': '进度判断错误', 'mem.lost': '记忆丢失' };
  const scan = [
    { step_index: 0, fm_id: 'tool.exec_error', level: '低', note: 'check tool', candidate_id: '0:tool.exec_error' },
    { step_index: 1, fm_id: 'tool.exec_error', level: '中', note: 'check tool', candidate_id: '1:tool.exec_error' },
    { step_index: 2, fm_id: 'judge.progress_error', level: '高', note: 'check progress', candidate_id: '2:judge.progress_error' },
    { step_index: 3, fm_id: 'mem.lost', level: '初筛排除', note: 'the original summary was retained',
      reason: '后续仍读取原始摘要', exclusion_evidence: [{ event_id: 'e3', quote: 'Original summary retained.' }],
      confirmed: false, candidate_id: '3:mem.lost', disposition: { status: 'excluded' as const, reason: '后续仍读取原始摘要' } },
  ];
  const review: Candidate[] = [{ ...scan[2], confirmed: true, disposition: { status: 'reported' } }];
  const finding = { fm_type: 'judge.progress_error', level: '中' } as Finding;
  const common = { names, onStep() {}, onFinding() {} };
  const pending = renderToStaticMarkup(createElement(CandidateAnalysis, {
    ...common, data: { scan }, status: 'running', findings: [], progress: [{ candidateId: scan[2].candidate_id, confirmed: true }],
  }));
  assert.match(pending, />发现 3 个可疑故障</);
  assert.match(pending, /待确认 2 个<\/span> <span>已确诊 1 个<\/span> <span>已排除 0 个/);
  assert.doesNotMatch(pending, /初筛排除 1 个|有嫌疑的模式|未发现嫌疑的已登记模式/);
  assert.match(pending, /已排除可疑点.*>初筛排除<\/span>.*后续仍读取原始摘要.*Original summary retained\./);
  assert.doesNotMatch(pending, /<select\b|疑似故障清单/);
  assert.match(pending, /<h3[^>]*>5维分析结果<\/h3>/);
  assert.match(pending, /aria-label="5维故障分布，初筛疑似故障[^"]*工具 2 个[^"]*执行 1 个/);
  assert.doesNotMatch(pending, /aria-label="5维故障分布[^"]*(自定义|其他)/);
  const validatingTools = pending.match(/<section aria-label="工具"[^>]*>.*?<\/section>/)?.[0] ?? '';
  const reviewedJudgment = pending.match(/<section aria-label="执行"[^>]*>.*?<\/section>/)?.[0] ?? '';
  assert.equal((validatingTools.match(/>验证中<\/span>/g) ?? []).length, 2);
  assert.match(reviewedJudgment, /进度判断错误<\/h5>.*?>已确认<\/span>/);
  assert.doesNotMatch(pending, /aria-label="(?:验证中|已确认)"/);
  const allReviewed = renderToStaticMarkup(createElement(CandidateAnalysis, {
    ...common, data: { scan }, status: 'running', findings: [],
    progress: scan.slice(0, 3).map((candidate, index) => ({ candidateId: candidate.candidate_id, confirmed: index === 2 })),
  }));
  assert.match(allReviewed, /发现 3 个可疑故障/);
  assert.match(allReviewed, /待确认 0 个<\/span> <span>已确诊 1 个<\/span> <span>已排除 2 个/);
  const earlyOnly = renderToStaticMarkup(createElement(CandidateAnalysis, {
    ...common, data: { scan: [scan[3]] }, status: 'running', findings: [],
  }));
  assert.match(earlyOnly, />未发现疑似故障</);
  assert.doesNotMatch(earlyOnly, /验证中|待确认|发现 1 个可疑故障/);

  const findings = [{ step: 2, f: finding }];
  const output = [{ step_index: 2, fm_list: [finding] }];
  const final = renderToStaticMarkup(createElement(CandidateAnalysis, { ...common, data: { scan, review, output }, status: 'done', findings }));
  assert.match(final, /发现故障 1 个/);
  assert.doesNotMatch(final, /<select\b|初筛排除 1 个/);
  assert.match(final, /已排除可疑点.*>初筛排除<\/span>.*Original summary retained\./);
  assert.match(final, /<h3[^>]*>5维分析结果<\/h3>/);
  assert.match(final, /aria-label="已确认故障模式"[^>]*><li[^>]*>进度判断错误<\/li><\/ul>/);
  assert.match(final, /aria-label="5维故障分布，已确认故障[^"]*工具 0 个[^"]*执行 1 个/);

  const empty = renderToStaticMarkup(createElement(CandidateAnalysis, { ...common, data: { scan: [] }, status: 'running', findings: [] }));
  assert.match(empty, />未发现疑似故障</);
  assert.doesNotMatch(empty, /验证中|待确认|5维分析结果|<select\b/);
});

test('published anomaly results group both confirmed faults and collapsed exclusions by category', async () => {
  const { CandidateAnalysis } = await import('@/app/(main)/agent-debug/CandidateAnalysis');
  const scan: Candidate[] = [
    { step_index: 1, fm_id: 'judge.progress_error', level: '中', note: 'judgment clue', source: 'internal clue source' },
    { step_index: 3, fm_id: 'tool.exec_error', level: '低', note: 'excluded clue' },
    { step_index: 5, fm_id: 'mem.lost', level: '中', note: 'memory clue' },
  ];
  const review: Candidate[] = [
    { ...scan[0], confirmed: true, disposition: { status: 'reported' } },
    { ...scan[1], confirmed: false, disposition: { status: 'excluded', reason: '该步骤已恢复' } },
    { ...scan[2], confirmed: false, disposition: { status: 'excluded', reason: '上下文中仍保留原记录' } },
  ];
  const judgment = { fm_type: 'judge.progress_error', level: '中', development: { manifestation: { step_index: 1, event_id: 'e1', note: 'judgment finding' }, root_cause: null } } as Finding;
  const perception = { fm_type: 'sense.missed_cue', level: '高', development: { manifestation: { step_index: 4, event_id: 'e4', note: 'perception finding' }, root_cause: null } } as Finding;
  const unclassified = { fm_type: 'custom.missing_context', level: '低', development: { manifestation: { step_index: 4, event_id: 'e4', note: 'unclassified finding' }, root_cause: null } } as Finding;
  const output = [{ step_index: 1, fm_list: [judgment] }, { step_index: 4, fm_list: [perception, unclassified] }];
  const inProgress = renderToStaticMarkup(createElement(CandidateAnalysis, {
    data: { scan, review }, status: 'running', findings: [], names: {}, onStep() {}, onFinding() {},
  }));
  const prepublicationExclusions = inProgress.match(/<details aria-label="已排除可疑点"[^>]*>.*?<\/details>/)?.[0] ?? '';
  assert.match(prepublicationExclusions, /<section aria-label="工具"[^>]*>.*?该步骤已恢复/);
  assert.match(prepublicationExclusions, /<section aria-label="输入"[^>]*>.*?上下文中仍保留原记录/);
  const stopped = renderToStaticMarkup(createElement(CandidateAnalysis, {
    data: { scan, review }, status: 'stopped', findings: [], names: {}, onStep() {}, onFinding() {},
  }));
  assert.match(stopped, /根因报告未发布。/);
  assert.match(stopped, /<details aria-label="已排除可疑点"/);
  assert.doesNotMatch(stopped, /疑似项仍待分析|<select\b/);
  const markup = renderToStaticMarkup(createElement(CandidateAnalysis, {
    data: { scan, review, output }, status: 'done', findings: publishedFindings(output),
    names: { 'judge.progress_error': '进度判断错误', 'sense.missed_cue': '遗漏线索', 'tool.exec_error': '工具执行失败', 'mem.lost': '记忆丢失' },
    onStep() {}, onFinding() {},
  }));
  assert.match(markup, /<section aria-label="执行"[^>]*>[^]*?<h5[^>]*>进度判断错误<\/h5>[^]*?<\/section>/);
  assert.match(markup, /<section aria-label="执行"[^>]*>[^]*?<h5[^>]*>遗漏线索<\/h5>[^]*?<\/section>/);
  assert.match(markup, /<h3[^>]*>5维分析结果<\/h3>/);
  assert.doesNotMatch(markup, /aria-label="5维故障分布[^"]*其他/);
  assert.match(markup, /另有 1 个故障尚未归入五维分类/);
  assert.match(markup, /<section aria-label="其他"[^>]*>[^]*?<h5[^>]*>自定义故障模式（missing_context）<\/h5>/);
  assert.doesNotMatch(markup, /aria-label="已确认"|aria-label="分析结果"|<section aria-label="自定义"|线索来源|internal clue source/);
  assert.match(markup, />查看根因<\/button>/);
  const excluded = markup.match(/<details aria-label="已排除可疑点"[^>]*>[^]*?<\/details>/)?.[0];
  assert.ok(excluded);
  assert.doesNotMatch(excluded, /<details[^>]*\bopen(?:=|\s|>)/);
  const tools = excluded.match(/<section aria-label="工具"[^>]*>[^]*?<\/section>/)?.[0] ?? '';
  const memory = excluded.match(/<section aria-label="输入"[^>]*>[^]*?<\/section>/)?.[0] ?? '';
  assert.match(tools, /工具执行失败.*该步骤已恢复/);
  assert.match(memory, /记忆丢失.*上下文中仍保留原记录/);
  const confirmed = markup.slice(0, markup.indexOf(excluded));
  assert.doesNotMatch(confirmed, /<section aria-label="(工具|输入)"/);
  assert.match(confirmed, /aria-label="执行"/);
});

test('fault mode hierarchy uses the Skill taxonomy and keeps an unclassified fallback', () => {
  assert.deepEqual(modePath('tool.exec_error', { 'tool.exec_error': '工具执行错误' }), ['外部故障', '工具维度', '工具类', '工具执行错误']);
  assert.deepEqual(modePath('custom.new_fault', {}), ['其他', '自定义故障模式（new_fault）']);
  assert.deepEqual(modePath('mem.loss', { 'mem.loss': '记忆丢失' }), ['外部故障', '输入维度', '记忆类', '记忆丢失']);
  assert.deepEqual(modePath('judge.causal_error', { 'judge.causal_error': '归因错误' }), ['内部故障', '执行维度', '判断类', '归因错误']);
  const counts = countFaultCategories([
    'input.error', 'mem.loss', 'tool.noise', 'ctx.rule_conflict', 'plan.req_omission',
    'sense.ignored', 'judge.causal_error', 'exec.logic_error',
  ]);
  assert.deepEqual(counts, [
    { category: '输入', count: 2 }, { category: '工具', count: 1 }, { category: '上下文', count: 1 },
    { category: '规划', count: 1 }, { category: '执行', count: 3 },
  ]);

});

test('the root-cause report shows the finding and its fault mode before evidence and step links', async () => {
  const { RootCauseReport } = await import('@/app/(main)/agent-debug/RootCauseReport');
  const f: Finding = {
    name: 'Premature completion', fm_type: 'judge.progress_error', level: '高', confidence: '高',
    summary: ['The agent said the export was complete, but the file was missing a row.', 'It stopped before checking the exported row count.'],
    lifecycle: 'active', silent: true,
    development: {
      manifestation: { step_index: 7, event_id: 'e7', note: 'The completion claim contradicted the result.' },
      direct_cause: { step_index: 7, event_id: 'e7', note: 'The agent announced completion based on generation alone.' },
      root_cause: { step_index: 1, event_id: 'e1', note: 'Generation was treated as verification.' },
      additional_points: [
        { kind: 'progression', step_index: 2, event_id: 'e2', note: 'The agent skipped the check.' },
        { kind: 'progression', step_index: 5, event_id: 'e5', note: 'The unchecked result was written.' },
        { kind: 'claim', step_index: 7, event_id: 'e7', note: 'Task complete' },
      ],
    },
    evidence: [
      { event_id: 'e6', quote: 'One missing row', explanation: 'The export was missing a row.' },
      { event_id: 'e2', quote: 'Skipped row count', explanation: 'The agent did not check the row count before finishing.' },
    ],
    fix: { actions: [{ dimension: 'skill', action: 'Inspect the output.' }], verification: 'Check against the requested criteria.' },
  };
  const markup = renderToStaticMarkup(createElement(RootCauseReport, {
    findings: [{ step: 7, f }], names: { 'judge.progress_error': '进度判断错误' }, onStep() {}, onSelect() {},
    developmentNodes: { 'judge.progress_error': {
      claim: { category: '声明', label: '被核查的声明' },
    } },
    trajectory: { goal: 'Verify', events: Array.from({ length: 8 }, (_, step) => ({
      event_id: 'e' + step, step_index: step, agent_name: 'worker', event_type: 'tool', status: 'success',
    })) },
  }));
  assert.match(markup, /^<section aria-label="根因诊断报告"[^>]*><div[^>]*><nav aria-label="已确认故障清单"/);
  const issueList = markup.match(/<nav aria-label="已确认故障清单"[^>]*>[^]*?<\/nav>/)?.[0] ?? '';
  assert.match(issueList, /<span class="min-w-0 text-sm font-semibold text-foreground[^"]*">进度判断错误<\/span><span[^>]*>步骤 7<\/span><span class="[^"]*\bbg-error-subtle\b[^"]*">严重度 高<\/span>/);
  assert.match(issueList, /<span class="block text-xs leading-relaxed text-foreground-secondary[^"]*">Premature completion<\/span>/);
  assert.match(markup, /<article[^>]*><header[^>]*><h4[^>]*>Premature completion<\/h4><p[^>]*>The agent said the export was complete, but the file was missing a row\. It stopped before checking the exported row count\.<\/p><div[^>]*>.*严重度 高.*可信度 高<\/span>.*<\/div><\/header>/);
  const faultMode = markup.match(/<h5[^>]*>故障模式<\/h5><ol aria-label="故障模式层级"[^>]*>[^]*?<\/ol>/)?.[0] ?? '';
  assert.match(faultMode, /内部故障.*判断类.*进度判断错误/);
  const development = markup.match(/<ol aria-label="故障发展反推顺序"[^>]*>.*?<\/ol>/)?.[0] ?? '';
  assert.deepEqual([...development.matchAll(/rounded-full bg-error"><\/span><div[^>]*>([^<]+)/g)].map(match => match[1]),
    ['故障现象', '触发条件', '直接原因', '根本原因']);
  assert.equal((development.match(/>步骤 7<\/button>/g) ?? []).length, 2);
  assert.match(development, /故障现象<button[^>]*>步骤 7<\/button>.*触发条件<\/div><p[^>]*>无<\/p>.*直接原因<button[^>]*>步骤 7<\/button>.*根本原因<button[^>]*>步骤 1<\/button>/);
  assert.doesNotMatch(development, /被核查的声明|发展节点|bg-foreground-muted/);
  const more = markup.match(/<\/article><details([^>]*)><summary[^>]*>.*?更多信息<\/summary>(.*?)<\/details>/s);
  assert.ok(more);
  assert.doesNotMatch(more[1], /\sopen(?:[=\s]|$)/);
  const supplemental = more[2].match(/<ol aria-label="补充发展节点反推顺序"[^>]*>.*?<\/ol>/)?.[0] ?? '';
  assert.match(supplemental, /被核查的声明<button[^>]*>步骤 7<\/button>.*Task complete.*步骤 5.*步骤 2/);
  assert.doesNotMatch(supplemental, /\bbg-error\b/);
  const evidence = markup.match(/<h5[^>]*>判定依据<\/h5>.*?<\/section>/)?.[0] ?? '';
  assert.match(evidence, /The export was missing a row\.<button[^>]*>查看步骤 6<\/button><\/p><blockquote[^>]*>One missing row<\/blockquote>/);
  assert.match(evidence, /The agent did not check the row count before finishing\.<button[^>]*>查看步骤 2<\/button><\/p><blockquote[^>]*>Skipped row count<\/blockquote>/);
  assert.doesNotMatch(evidence, /声明核查|Task complete/);
  assert.doesNotMatch(markup, /<h5[^>]*>故障影响|因果里程碑|<button[^>]*>[^<]*步骤 [034]<\/button>/);
});

test('a new diagnosis publishes a configured timeline and several independent downstream impacts', async () => {
  const { RootCauseReport } = await import('@/app/(main)/agent-debug/RootCauseReport');
  const cwd = mkdtempSync(path.join(tmpdir(), 'agent-debug-development-'));
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const run = (name: string, ...args: string[]) => spawnSync('python3', [path.join(scripts, name + '.py'), ...args], { cwd, encoding: 'utf8' });
  function ok(name: string, ...args: string[]) {
    const result = run(name, ...args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
  }
  const write = (name: string, value: unknown) => writeFileSync(path.join(cwd, name), JSON.stringify(value));
  write('bundle.json', { format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'ex', executions: [
    { execution: { id: 'ex' }, session: { interactions: [
      { role: 'user', content: 'Export all three rows.' },
      { role: 'assistant', content: 'Use only the first page.' },
      { role: 'assistant', content: 'Exported two rows.' },
      { role: 'assistant', content: 'The next batch will import the incomplete export.' },
    ] } },
  ] });
  ok('diagnosis_stage', 'prepare');
  const trajectory = JSON.parse(readFileSync(path.join(cwd, 'trajectory.json'), 'utf8'));
  const [requirement, root, manifestation, downstream] = trajectory.events;
  ok('trajectory', 'trajectory.json', 'nodes', '--level', '1', '--out', 'expected_L1.json');
  ok('diagnosis_stage', 'profile', '--prepare-views');
  const artifact = (name: string) => readFileSync(path.join(cwd, name), 'utf8');
  assert.deepEqual(JSON.parse(artifact('nodes_L1.json')), JSON.parse(artifact('expected_L1.json')));
  assert.deepEqual(JSON.parse(artifact('nodes_L2.json')).steps.map((step: { step_index: number }) => step.step_index),
    trajectory.events.map((event: { step_index: number }) => event.step_index));
  assert.match(artifact('scan-index.txt'), /Export all three rows\./);
  assert.match(artifact('scan-index.txt'), /Exported two rows\./);
  const fm_type = 'plan.req_omission';
  const candidate = { step_index: manifestation.step_index, fm_id: fm_type, level: '高', note: 'Missing a row',
    candidate_id: `${manifestation.step_index}:${fm_type}` };
  const earlyReason = '原始要求完整，缺行来自执行。';
  const early = {
    step_index: manifestation.step_index, fm_id: 'input.error', level: '初筛排除', note: '核对原始输入',
    candidate_id: `${manifestation.step_index}:input.error`,
    confirmed: false, reason: earlyReason, disposition: { status: 'excluded', reason: earlyReason },
    exclusion_evidence: [{ event_id: requirement.event_id, quote: 'Export all three rows.' }],
  };
  write('candidates.json', [candidate, early]);
  ok('diagnosis_stage', 'scan', '--require-disposition');
  const reviewed = { ...candidate, confirmed: true, disposition: { status: 'reported' } };
  write('candidates.json', [reviewed, early]);
  const point = (event: { event_id: string; step_index: number }, note: string) =>
    ({ event_id: event.event_id, step_index: event.step_index, note });
  const evidence = [
    { event_id: root.event_id, quote: 'Use only the first page.', explanation: 'The agent did not plan to read later pages.' },
    { event_id: manifestation.event_id, quote: 'Exported two rows.', explanation: 'The export had one fewer row than requested.' },
  ];
  const finding: Finding = { fm_type, name: 'Omitted records', level: '高', confidence: '高', lifecycle: 'active', silent: true,
    summary: ['The export included only two of the three requested rows.', 'It processed just the first page.'],
    development: {
      manifestation: point(manifestation, 'Omitted one row'),
      direct_cause: point(root, 'Only the first page was used'),
      root_cause: point(root, 'Chosen first page'),
      additional_points: [{ kind: 'requirement', ...point(requirement, 'Export all rows') }],
    }, evidence,
    impacts: [
      { kind: 'observed', summary: 'Delivery is one row short',
        evidence: [{ event_id: manifestation.event_id, quote: 'Exported two rows.' }] },
      { kind: 'risk', summary: 'The next batch may process incomplete data',
        evidence: [{ event_id: downstream.event_id, quote: 'The next batch will import the incomplete export.' }] },
    ],
    fix: { actions: [{ dimension: 'skill', action: 'Export every page' }, { dimension: 'harness', action: 'Reject an incomplete export' }],
      verification: 'Count three rows' } };
  const group = { step_index: manifestation.step_index, event_id: manifestation.event_id, fm_list: [finding] };
  const validate = () => run('verify_output', '--trajectory', 'trajectory.json', '--output', 'output.json');
  for (const summary of [undefined, 'Only one sentence.', ['Only one sentence.'], ['One sentence.', '  '], ['One.', 'Two.', 'Three.', 'Four.']]) {
    write('output.json', [{ ...group, fm_list: [{ ...finding, summary }] }]);
    const invalid = validate();
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.match(invalid.stdout, /FAIL.*CHECK2.*summary/);
  }
  const invalidFixes = [
    { actions: [], verification: finding.fix.verification },
    { actions: [{ dimension: 'unknown', action: 'Re-run the export' }], verification: finding.fix.verification },
    { actions: finding.fix.actions, verification: '' },
    { action: 'Export every page', verification: finding.fix.verification },
  ];
  for (const fix of invalidFixes) {
    write('output.json', [{ ...group, fm_list: [{ ...finding, fix }] }]);
    const invalid = validate();
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.match(invalid.stdout, /FAIL.*CHECK9 fix/);
  }
  const development = finding.development;
  const [req] = development.additional_points!;
  const invalidCases: [unknown, RegExp][] = [
    [{ ...development, additional_points: [] }, /缺少必填的发展节点 requirement/],
    [{ ...development, additional_points: [{ kind: 'requirement', ...point(downstream, 'Too late') }] }, /不符合模式顺序或轨迹步序/],
    [{ ...development, manifestation: { ...development.manifestation, event_id: root.event_id } }, /未指向同一个真实轨迹步骤和事件/],
    [{ ...development, manifestation: { ...development.manifestation, between: [0, 2] } }, /只接受 step_index、event_id、note/],
    [{ ...development, manifestation: undefined }, /缺少必填的发展角色 manifestation/],
    [{ ...development, root_cause: null }, /发展角色 root_cause 只接受/],
    [{ ...development, trigger: point(requirement, 'Unreferenced trigger') }, /trigger 须在判定依据中引用对应事件/],
    [{ ...development, trigger: point(manifestation, 'Late trigger') }, /trigger 不得晚于直接原因/],
    [{ ...development, additional_points: [req, req] }, /只允许出现一次/],
  ];
  for (const [development, message] of invalidCases) {
    write('output.json', [{ ...group, fm_list: [{ ...finding, development }] }]);
    const invalid = validate();
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.match(invalid.stdout, message);
  }
  write('output.json', [{ ...group, fm_list: [{ ...finding, evidence: undefined, assessment: { evidence } }] }]);
  const wrapped = validate();
  assert.equal(wrapped.status, 2);
  assert.match(wrapped.stdout, /FAIL.*只允许协议规定的字段/);
  assert.match(wrapped.stdout, /FAIL.*CHECK3 判定依据/);
  for (const explanation of [undefined, '   ']) {
    write('output.json', [{ ...group, fm_list: [{ ...finding, evidence: [evidence[0], { ...evidence[1], explanation }] }] }]);
    assert.match(validate().stdout, /FAIL.*CHECK3 判定依据.*explanation/);
  }
  const claim = { kind: 'claim', ...point(manifestation, 'Exported two rows.') };
  const claimFinding = { ...finding, fm_type: 'judge.causal_error', development: { ...development, additional_points: [claim] } };
  write('output.json', [{ ...group, fm_list: [{ ...claimFinding, development: { ...development, additional_points: [] } }] }]);
  assert.match(validate().stdout, /缺少必填的发展节点 claim/);
  write('output.json', [{ ...group, fm_list: [claimFinding] }]);
  assert.equal(validate().status, 0);
  const externalEvent = { ...manifestation, output: 'HTTP 503 from upstream', belief: 'The upstream cause was DNS.' };
  const externalTrajectory = { ...trajectory, events: [requirement, root, externalEvent, downstream] };
  const external: Finding = {
    ...finding, fm_type: 'tool.exec_error', silent: false, impacts: undefined,
    summary: ['The export request failed.', 'The service returned a 503 error.', 'The report could not establish why the service failed.'],
    development: { manifestation: point(externalEvent, 'The upstream request failed'), root_cause: null },
    evidence: [{ event_id: externalEvent.event_id, quote: 'HTTP 503 from upstream', explanation: 'The upstream service rejected the request.' }],
  };
  write('trajectory-external.json', externalTrajectory);
  write('output.json', [{ ...group, fm_list: [{ ...external, evidence: [
    { ...external.evidence[0], quote: externalEvent.belief },
  ] }] }]);
  assert.match(run('verify_output', '--trajectory', 'trajectory-external.json', '--output', 'output.json').stdout,
    /须引用显现事件的原始输入、输出或错误/);
  write('output.json', [{ ...group, fm_list: [external] }]);
  ok('verify_output', '--trajectory', 'trajectory-external.json', '--output', 'output.json');
  const externalMarkup = renderToStaticMarkup(createElement(RootCauseReport, {
    findings: [{ step: manifestation.step_index, f: external }], trajectory: externalTrajectory, names: {},
    onStep() {}, onSelect() {},
  }));
  assert.match(externalMarkup, /故障现象.*触发条件<\/div><p[^>]*>无<\/p>.*直接原因<\/div><p[^>]*>无<\/p>.*根本原因<\/div><p[^>]*>无<\/p>/s);
  assert.doesNotMatch(externalMarkup, /补充发展节点/);
  const [observed, risk] = finding.impacts!;
  const invalidImpacts: [unknown, RegExp][] = [
    [[], /impacts 须为非空数组/],
    [[{ ...risk, requirement: { source: 'goal', quote: 'Export all three rows.' } }], /第 1 条影响须包含/],
    [[{ ...risk, evidence: [{ event_id: requirement.event_id, quote: 'Export all three rows.' }] }], /故障发生当步或后续事件/],
    [[observed, { ...risk, evidence: [{ event_id: downstream.event_id, quote: 'invented result' }] }], /第 2 条影响须引用/],
  ];
  for (const [impacts, message] of invalidImpacts) {
    write('output.json', [{ ...group, fm_list: [{ ...finding, impacts }] }]);
    const invalid = validate();
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.match(invalid.stdout, message);
  }
  write('output.json', [{ ...group, fm_list: [{ ...finding, impacts: undefined, impact: observed }] }]);
  assert.match(validate().stdout, /FAIL.*只允许协议规定的字段/);
  write('output.json', [{ ...group, fm_list: [{ ...finding, impacts: undefined }] }]);
  assert.equal(validate().status, 0);
  write('trajectory-without-goal.json', { ...trajectory, goal: '', goal_event_id: undefined, events: trajectory.events.slice(1) });
  write('output.json', [{ ...group, fm_list: [{ ...finding, fm_type: 'custom.incomplete_export', development: { ...development, additional_points: [] } }] }]);
  ok('verify_output', '--trajectory', 'trajectory-without-goal.json', '--output', 'output.json');
  write('output.json', [group]);
  write('candidates.json', [reviewed, { ...early, level: '低' }]);
  assert.match(run('diagnosis_stage', 'review', '--require-disposition').stderr, /初筛排除项须原样保留/);
  write('candidates.json', [{ ...reviewed, fm_id: early.fm_id }, early]);
  write('output.json', [{ ...group, fm_list: [{ ...finding, fm_type: early.fm_id }] }]);
  assert.match(run('diagnosis_stage', 'review', '--require-disposition').stderr, /不得纳入最终清单/);
  write('candidates.json', [reviewed, early]);
  write('output.json', [group]);
  ok('diagnosis_stage', 'review', '--require-disposition');
  ok('diagnosis_stage', 'verify', '--require-disposition');
  const validation = JSON.parse(readFileSync(path.join(cwd, 'validation.json'), 'utf8'));
  assert.deepEqual(validation.developmentNodes[fm_type].requirement, { category: '需求', label: '未满足的需求' });
  assert.deepEqual(readdirSync(cwd).filter(name => name.endsWith('.md')), []);
  const markup = renderToStaticMarkup(createElement(RootCauseReport, {
    findings: publishedFindings([group]), trajectory, names: {}, developmentNodes: validation.developmentNodes,
    onStep() {}, onSelect() {},
  }));
  assert.deepEqual([...markup.matchAll(/<h5[^>]*>([^<]+)<\/h5>/g)].map(match => match[1]),
    ['故障模式', '发展过程', '修复与复测', '补充发展节点', '故障影响', '判定依据']);
  const more = markup.match(/<\/article><details([^>]*)><summary([^>]*)>.*?更多信息<\/summary>.*?<\/section><\/div><\/details>/s);
  assert.ok(more);
  assert.doesNotMatch(more[1], /\sopen(?:[=\s]|$)/);
  assert.match(more[0], /补充发展节点.*未满足的需求.*故障影响.*判定依据/s);
  assert.doesNotMatch(more[0], /修复与复测/);
  const primary = markup.split('</article>')[0];
  assert.match(primary, /故障现象.*触发条件<\/div><p[^>]*>无<\/p>.*直接原因.*根本原因/);
  assert.doesNotMatch(primary, /未满足的需求/);
  const requirementAtRoot = { ...req, step_index: root.step_index, event_id: root.event_id };
  const legacy = { ...finding, development: [
    requirementAtRoot,
    { kind: 'root_cause', ...point(root, 'Chosen first page') },
    { kind: 'manifestation', ...development.manifestation },
  ], summary: undefined };
  const legacyMarkup = renderToStaticMarkup(createElement(RootCauseReport, {
    findings: publishedFindings([{ ...group, fm_list: [legacy] }]), trajectory, names: {},
    developmentNodes: validation.developmentNodes, onStep() {}, onSelect() {},
  }));
  assert.match(legacyMarkup.split('</article>')[1], /未满足的需求<button[^>]*>步骤 \d+<\/button>/);
  assert.match(legacyMarkup, /<h4[^>]*>Omitted records<\/h4><p[^>]*>Omitted one row Chosen first page<\/p>/);
  assert.match(markup, /已证实.*Delivery is one row short.*潜在风险.*The next batch may process incomplete data/);
  assert.match(markup, new RegExp(`影响证据 1 条.*The next batch will import.*查看步骤 ${downstream.step_index}`));
  const repair = markup.match(/<h5[^>]*>修复与复测<\/h5>(.*?)<\/article>/s)?.[1] ?? '';
  assert.match(repair, /<section class="[^"]*\bborder-b\b[^"]*"><h6[^>]*>建议修复<\/h6><ol[^>]*>/);
  assert.match(repair, /<li[^>]*><span[^>]*>Skill<\/span> Export every page<\/li><li[^>]*><span[^>]*>Harness<\/span> Reject an incomplete export<\/li>/);
  assert.match(repair, /<\/ol><\/section><section[^>]*><h6[^>]*>复测通过标准<\/h6><p[^>]*>Count three rows/);
  assert.equal((markup.match(/复测通过标准/g) ?? []).length, 1);
  assert.doesNotMatch(markup, /对应需求/);
  assert.equal(optimizationFindings({ trajectory, output: [group] }).findings[0].rootStep, root.step_index);
});

test('Skill exports model and tool-result locations for signals on the same step', () => {
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const result = spawnSync('python3', ['-c', `
from trajectory import build_view
events = [{"event_id":"e0","step_index":0,"status":"failure","meta":{"tool":"bash"},"output":"bash: test\\n-> failed"},
          {"event_id":"e1","step_index":1,"status":"success","meta":{"tool":"bash"},"belief":"The task is now complete.","output":"bash: check\\n-> AssertionError"}]
node = next(row for row in build_view({"events": events})["steps"] if row["step_index"] == 1)
assert node["signal_locations"]["completion_claim"] == "model", node
assert node["signal_locations"]["masked_failure"] == "result", node
assert "status_or_error" not in node["signal_locations"], node
`], { cwd: scripts, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('full node output retains evidence beyond the diagnostic summary limits', () => {
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const result = spawnSync('python3', ['-c', `
from contextlib import redirect_stdout
from io import StringIO
from trajectory import build_view, render
command = "x" * 170 + " --required-option"
output = "y" * 180 + "\\nverification evidence"
trajectory = {"goal": "Check it", "events": [
    {"event_id": "e0", "step_index": 0, "status": "success", "meta": {"tool": "bash"},
     "output": "bash: " + command + "\\n-> " + output},
]}
def rendered(mode):
    stream = StringIO()
    with redirect_stdout(stream):
        render(build_view(trajectory, level=2, mode=mode))
    return stream.getvalue()
assert "--required-option" in rendered("full") and "verification evidence" in rendered("full")
assert "--required-option" not in rendered("summary") and "verification evidence" not in rendered("summary")
`], { cwd: scripts, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('native stage adapter preserves initial candidates and gates an empty result', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'agent-debug-'));
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const run = (name: string, ...args: string[]) => spawnSync('python3', [path.join(scripts, name + '.py'), ...args], { cwd, encoding: 'utf8' });
  function ok(name: string, ...args: string[]) {
    const p = run(name, ...args);
    assert.equal(p.status, 0, p.stderr + p.stdout);
  }
  const write = (name: string, data: unknown) => writeFileSync(path.join(cwd, name), JSON.stringify(data));
  write('bundle.json', { format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'ex', executions: [
    { execution: { id: 'ex' }, session: { query: 'Background monitor', interactions: [{ role: 'assistant', content: 'ok' }] } },
  ] });
  ok('diagnosis_stage', 'prepare');
  const trajectory = JSON.parse(readFileSync(path.join(cwd, 'trajectory.json'), 'utf8'));
  assert.equal(trajectory.goal, '');
  assert.equal(trajectory.goal_event_id, undefined);
  ok('trajectory', 'trajectory.json', 'nodes', '--level', '1', '--out', 'nodes_L1.json');
  ok('diagnosis_stage', 'profile');
  const initial = { step_index: 0, fm_id: 'custom.example', level: '低', note: 'check', source: 'internal' };
  write('candidates.json', [initial]);
  ok('diagnosis_stage', 'scan');
  ok('diagnosis_stage', 'scan');
  assert.notEqual(run('diagnosis_stage', 'review').status, 0);
  write('candidates.json', [{ ...initial, confirmed: false, reason: '证据不足' }]);
  ok('diagnosis_stage', 'review');
  assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, 'scan.json'), 'utf8')), [initial]);
  write('output.json', [{}]);
  assert.notEqual(run('diagnosis_stage', 'verify').status, 0);
  write('output.json', []);
  const validation = run('diagnosis_stage', 'verify');
  assert.equal(validation.status, 0, validation.stderr);
  assert.equal(validation.stdout.trim(), '诊断产物校验通过。');
  assert.deepEqual(readdirSync(cwd).filter(name => name.endsWith('.md')), []);
});

for (const earlyOnly of [false, true]) test(
  earlyOnly ? 'verification skips root-cause review when every candidate is ruled out at scan' :
    'native verification publishes an empty JSON result from a completed empty scan', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'agent-debug-empty-scan-'));
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  function run(name: string, ...args: string[]) {
    return spawnSync('python3', [path.join(scripts, name + '.py'), ...args], { cwd, encoding: 'utf8' });
  }
  function ok(name: string, ...args: string[]) {
    const result = run(name, ...args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
  }
  writeFileSync(path.join(cwd, 'bundle.json'), JSON.stringify({
    format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'ex',
    executions: [{ execution: { id: 'ex' }, session: { interactions: [{ role: 'assistant', content: 'ok' }] } }],
  }));
  ok('diagnosis_stage', 'prepare');
  ok('trajectory', 'trajectory.json', 'nodes', '--level', '1', '--out', 'nodes_L1.json');
  ok('diagnosis_stage', 'profile');
  const trajectory = JSON.parse(readFileSync(path.join(cwd, 'trajectory.json'), 'utf8'));
  const reason = '原始结果支持结论';
  const candidate = {
    step_index: 0, fm_id: 'judge.progress_error', level: '初筛排除', note: '直接核对了原文',
    candidate_id: '0:judge.progress_error', confirmed: false, reason, disposition: { status: 'excluded', reason },
    exclusion_evidence: [{ event_id: trajectory.events[0].event_id, quote: 'ok' }],
  };
  if (earlyOnly) {
    writeFileSync(path.join(cwd, 'candidates.json'), JSON.stringify([{ ...candidate, exclusion_evidence: [] }]));
    assert.match(run('diagnosis_stage', 'scan', '--require-disposition').stderr, /须提供可核对的轨迹原文/);
  }
  const expected = earlyOnly ? [candidate] : [];
  writeFileSync(path.join(cwd, 'candidates.json'), JSON.stringify(expected));
  ok('diagnosis_stage', 'scan', '--require-disposition');
  writeFileSync(path.join(cwd, 'output.json'), '[{}]');
  assert.notEqual(run('diagnosis_stage', 'verify', '--require-disposition').status, 0);
  writeFileSync(path.join(cwd, 'output.json'), '[]');
  ok('diagnosis_stage', 'verify', '--require-disposition');
  ok('diagnosis_stage', 'verify', '--require-disposition');
  assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, 'output.json'), 'utf8')), []);
  assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, 'review.json'), 'utf8')), expected);
  assert.deepEqual(readdirSync(cwd).filter(name => name.endsWith('.md')), []);
  assert.equal(JSON.parse(readFileSync(path.join(cwd, 'validation.json'), 'utf8')).passed, true);
});

test('a prepared Bench bundle preserves task evidence, diagnostic steps and the submission portrait', async t => {
  const { validateTraceBundle } = await import('../src/lib/trace-transfer');
  const { buildTracePortrait } = await import('../src/lib/diagnosis/trace-portrait');
  const source = readFileSync(new URL('./fixtures/diagnosis/bench-rebuilt.trace-bundle.json', import.meta.url), 'utf8');
  const bundle = validateTraceBundle(JSON.parse(source));
  const cwd = mkdtempSync(path.join(tmpdir(), 'fault-bench-bundle-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, 'bundle.json'), source);
  for (const args of [['prepare'], ['profile', '--prepare-views']]) {
    const result = spawnSync('python3', [path.resolve('skills/agent-debug-diagnosis/scripts/diagnosis_stage.py'), ...args], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
  }
  const trajectory = JSON.parse(readFileSync(path.join(cwd, 'trajectory.json'), 'utf8'));
  const nodes = JSON.parse(readFileSync(path.join(cwd, 'nodes_L1.json'), 'utf8'));
  const [brief, failure, submission] = trajectory.events;
  assert.equal(trajectory.events.length, 3);
  assert.equal(trajectory.goal, 'Write the requested report with a header.');
  assert.equal(trajectory.goal_event_id, brief.event_id);
  assert.equal(brief.event_type, 'user_input');
  assert.deepEqual(trajectory.events.map((event: { step_index: number }) => event.step_index), [0, 1, 2]);
  assert.deepEqual(failure.meta.source_refs, [{ executionId: 'bench-fixture', interactionIndex: 1, toolCallIndex: 0 }]);
  assert.equal(failure.status, 'failure');
  assert.equal(failure.meta.returncode, 2);
  assert.match(failure.output, /missing prerequisite/);
  assert.equal(submission.belief, 'Analysis only');
  assert.match(submission.output, /Submission body/);
  const portrait = buildTracePortrait(bundle, trajectory.events, nodes.steps);
  assert.equal(portrait.userInteractions, 1);
  assert.equal(portrait.toolErrors, 1);
  assert.equal(portrait.steps[1].error, true);
  assert.equal(portrait.steps[2].preview?.model?.body, 'Submission body');
  assert.equal(portrait.steps[2].preview?.model?.response, 'body');
  assert.equal(portrait.steps[2].conclusion, true);
});

test('native interactions, request messages, and span-only traces keep verifiable sources', () => {
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const result = spawnSync('python3', ['-c', `
from trace_bundle_to_trajectory import convert
from trajectory import segment
def bundle(session, *children):
    return {"format":"agent-insight.trace-bundle","version":1,"rootExecutionId":"root","executions":[
        {"execution":{"id":"root","query":"Dashboard title"},"session":session}, *children]}
user = {"role":"user","content":[{"type":"text","text":"Use the signed records."}],"timestamp":10}
native = convert(bundle({"query":"Scheduler label","interactions":[user,
    {"role":"assistant","timestamp":20,"requestMessages":[user],
     "parts":[{"type":"reasoning","text":"Read the records first."}],
     "tool_calls":[{"id":"read-1","name":"read","arguments":{"path":"signed.csv"},"state":"running"}]},
    {"role":"tool","timestamp":30,"name":"read","tool_call_id":"read-1","content":"File unavailable","exit_code":2},
    {"role":"user","content":"Use the signed records.","timestamp":40},
    {"role":"assistant","content":"The file is unavailable.","timestamp":50},
    {"role":"assistant","content":"The file is unavailable.","timestamp":60},
]}, {"execution":{"id":"child","isSubagent":True},"session":{"query":"Child label","interactions":[
    {"role":"assistant","timestamp":35,"content":"Independent child work"}]}}))
first, call, returned, child, repeated, answer, repeated_answer = native["events"]
assert native["goal"] == "Use the signed records." and native["goal_event_id"] == first["event_id"]
assert [first["event_type"], repeated["event_type"]] == ["user_input", "user_input"]
assert call["meta"]["source_refs"] == [{"executionId":"root","interactionIndex":1,"toolCallIndex":0}]
assert returned["status"] == "failure" and returned["meta"]["call_id"] == "read-1"
assert returned["meta"]["role"] == "tool" and segment(returned, False, None)["tool_call"] is None
assert segment(answer, False, None)["text"] == repeated_answer["output"] and child["meta"]["is_subagent"]
remote = convert(bundle({"query":"Workflow display name","interactions":[
    {"role":"user","content":"Display placeholder","trace_synthetic":True},
    {"role":"assistant","requestMessages":[{"role":"system","content":"App instructions"},{"role":"user","content":"Summarize this chart"}],
     "content_blocks":[{"type":"reasoning","text":"Compare the axes."}]}]}))
user, model = remote["events"]
assert remote["goal"] == "Summarize this chart" and user["meta"]["source_refs"][0]["messageIndex"] == 1
assert model["output"] is None and model["belief"] == "Compare the axes."
span_only = convert(bundle({"query":"Trace label","langfuseTraceNodes":[
    {"spanId":"llm","kind":"llm","input":{"messages":[{"role":"user","content":"Read the sensor"}]},
     "startedAt":100,"output":{"content":"Reading"}},
    {"spanId":"tool","kind":"tool","name":"read","startedAt":101,"input":{"sensor_id":"a"},"output":"Sensor unavailable","status":"error"}
]}))
assert span_only["goal"] == "Read the sensor"
assert span_only["events"][0]["meta"]["source_refs"] == [{"executionId":"root","spanId":"llm","messageIndex":0}]
assert span_only["events"][2]["event_type"] == "tool_result" and span_only["events"][2]["status"] == "failure"
assert 'sensor_id' in span_only["events"][2]["input"]
`], { cwd: scripts, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('proxy envelopes retain assistant output, tool calls and results with raw source indexes', () => {
  const result = spawnSync('python3', ['-c', `
from trace_bundle_to_trajectory import convert
session = {"interactions": [
    {"requestMessages":[{"role":"user","content":"Check the record."}],
     "responseMessage":{"role":"assistant","reasoning_content":"Read the record first."},
     "toolCalls":[{"id":"read-1","function":{"name":"read","arguments":{"path":"record"}}}]},
    {"requestMessages":[{"role":"user","content":"Check the record."},
                       {"role":"tool","tool_call_id":"read-1","content":"Record missing","status":"error"}],
     "responseMessage":{"role":"assistant","content":"I could not read the record."}},
]}
bundle = {"format":"agent-insight.trace-bundle","rootExecutionId":"root",
          "executions":[{"execution":{"id":"root"},"session":session}]}
user, call, result, answer = convert(bundle)["events"]
assert user["output"] == "Check the record."
assert call["belief"] == "Read the record first."
assert call["meta"]["source_refs"] == [{"executionId":"root","interactionIndex":0,"toolCallIndex":0}]
assert result["output"] == "Record missing" and result["status"] == "failure"
assert result["meta"]["source_refs"] == [{"executionId":"root","interactionIndex":1,"messageIndex":1}]
assert answer["output"] == "I could not read the record."
assert answer["meta"]["source_refs"] == [{"executionId":"root","interactionIndex":1}]
`], { cwd: path.resolve('skills/agent-debug-diagnosis/scripts'), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('leading titles from older collectors need independently captured user evidence', () => {
  const result = spawnSync('python3', ['-c', `
from trace_bundle_to_trajectory import convert
def bundle(framework, items):
    return {"format":"agent-insight.trace-bundle","rootExecutionId":"root",
            "executions":[{"execution":{"id":"root","framework":framework},"session":{"interactions":items}}]}
for framework, title in (("qoder","Qoder session"), ("qwencode","Qwen Code Session"),
                         ("llamaindex","LlamaIndex Session"), ("langfuse-langgraph","Langfuse LangGraph Session"),
                         ("langfuse","Langfuse LangGraph Session"), ("jiuwenswarm","jiuwenswarm run")):
    lead = {"role":"user","content":title}
    model = {"role":"assistant","content":"Collected response."}
    old = convert(bundle(framework, [lead, model]))
    assert not old["goal"] and len(old["events"]) == 1, old
    model["requestMessages"] = [lead]
    captured = convert(bundle(framework, [lead, model]))
    assert captured["goal"] == title
    assert captured["events"][0]["meta"]["source_refs"] == [{"executionId":"root","interactionIndex":1,"messageIndex":0}]
assert convert(bundle("unrelated", [{"role":"user","content":"Qoder session"}]))["goal"] == "Qoder session"
`], { cwd: path.resolve('skills/agent-debug-diagnosis/scripts'), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('fault rules preserve span errors and distinguish tool results from commands and model claims', () => {
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const result = spawnSync('python3', ['-c', String.raw`
from trajectory import build_view, scan_rules, scan_v1_candidates
from trace_bundle_to_trajectory import convert

def call(command, output, **kwargs):
    return {"role": "assistant", "tool_calls": [{
        "function": {"name": "bash", "arguments": {"command": command}},
        "state": "completed", "output": output, **kwargs
    }]}

session = {
    "interactions": [
        {"role": "user", "content": "Tell me when all tests pass."},
        call("cat helper.py", "if task.done(): pass"),
        call("echo AssertionError", "ordinary result"),
        call("train", "WARNING: enable debug to see the full traceback."),
        call("train", "STDERR: Traceback (most recent call last):\nReturn code: 1"),
        call("train", "ok"),
        call("ps", {"stderr": "bash: ps: command not found", "exitCode": 127}),
        call("build", "finished", exitCode=2),
        call("wait", "[Execution timed out (120.0 seconds).]"),
        call("submit", "found 0 actions", state="error"),
        {"role": "assistant", "content": "All 28 tests pass."},
        call("grep anything", "found status text"),
        {"role": "assistant", "content": "Task completed."},
        call("read a.csv", None, id="linked", state="running"),
    ],
    "langfuseTraceNodes": [
        {"spanId": "linked-span", "kind": "tool", "toolCallId": "linked", "name": "bash",
         "status": "error", "output": "bash: read: command not found"},
        {"spanId": "standalone-span", "kind": "tool", "name": "bash", "status": "error", "output": "tool failed"},
    ],
}
trajectory = convert({"format": "agent-insight.trace-bundle", "executions": [
    {"execution": {"id": "root"}, "session": session}
]})
events = trajectory["events"]
assert len(events) == 15
assert events[13]["meta"]["source_refs"][0]["spanId"] == "linked-span"
assert events[14]["meta"]["source_refs"][0] == {"executionId": "root", "spanId": "standalone-span"}
assert events[6]["meta"]["returncode"] == 127 and events[7]["meta"]["returncode"] == 2
hits = {}
for match in scan_rules(events):
    hits.setdefault(match["step_index"], set()).update(match["rules"])
assert not any(step in hits for step in (0, 1, 2, 3, 11))
assert hits[4] == {"masked_failure"}
assert hits[5] == {"repeated_command"}
assert hits[6] == {"command_not_found", "status_or_error"}
assert hits[7] == {"status_or_error"}
assert hits[8] == {"timeout_killed"}
assert hits[9] == {"harness_reject", "status_or_error"}
assert hits[10] == {"completion_claim", "claim_after_failure"}
assert hits[12] == {"completion_claim", "claim_after_failure"}
assert hits[13] == {"command_not_found", "status_or_error"}
assert hits[14] == {"status_or_error"}
assert next(c for c in scan_v1_candidates(events) if c["step_index"] == 4)["recovered"]
failure = next(node for node in build_view(trajectory, level=0)["steps"] if node["step_index"] == 4)
assert failure["signal_locations"]["masked_failure"] == "result"

session = {"interactions": [
    call("echo help", "test status", state="success"),
    call("run", "ok", observed_signal="unrecognized_marker"),
    {"role": "assistant", "content": "All done!"},
    call("eval", '/bin/sh: 10: Syntax error: "&&" unexpected', state="unknown"),
    call("python", "SyntaxError: invalid syntax", state="unknown"),
    call("compound", "ERROR: Cannot execute multiple commands at once.", state="unknown"),
]}
events = convert({"format": "agent-insight.trace-bundle", "executions": [{"session": session}]})["events"]
assert [(hit["step_index"], hit["rules"][0]) for hit in scan_rules(events)] == [
    (5, "harness_reject"), (3, "masked_failure"), (4, "masked_failure"),
    (2, "completion_claim"), (2, "claim_without_recent_verification")
]
`], { cwd: scripts, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('cross-step signals use the same execution, explicit paths, and observed repairs', () => {
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const result = spawnSync('python3', ['-c', String.raw`
from trajectory import build_view, scan_v1_candidates
from trace_bundle_to_trajectory import convert

def tool(command, result="", status="completed", *, agent="agent", call_id=None):
    return {"role": "assistant", "agent": agent, "tool_calls": [{
        "id": call_id, "function": {"name": "bash", "arguments": {"command": command}},
        "state": status, "output": result,
    }]}

def scan(steps, goal="Save the generated script to /app/result.py."):
    asks = [{"role": "user", "content": goal}, *steps]
    bundle = {"format": "agent-insight.trace-bundle", "executions": [
        {"execution": {"id": "root"}, "session": {"interactions": asks}},
    ]}
    trajectory = convert(bundle)
    view = build_view(trajectory, level=1)
    return ({row["step_index"]: row["signal_locations"] for row in view["steps"]},
            scan_v1_candidates(trajectory["events"], goal=trajectory["goal"]))

def steps_with(result, rule):
    return [step for step, locations in result[0].items() if rule in locations]

claim = {"role": "assistant", "agent": "agent", "content": "All tasks completed successfully."}
wrong = tool("cd /app/work && cat result.py", "print(4)", "unknown")
exact = tool("test -s /app/result.py")
mismatch = "verification_target_mismatch"
result = scan([wrong, claim, claim])
assert steps_with(result, mismatch) == [2]
assert result[0][2][mismatch] == "model"
assert any(mismatch in c["rules"] for c in result[1])
assert not steps_with(scan([wrong, exact, claim]), mismatch)
assert steps_with(scan([tool("cat /app/work/result.py", "[1,2]", "unknown"), claim]), mismatch) == [2]
assert not steps_with(scan([tool("cat /app/work/result.py", "(no observation found for this action)", "unknown"), claim]), mismatch)
assert not steps_with(scan([tool("cat /app/work/result.py", "print(4)", agent="different"), claim]), mismatch)
assert not steps_with(scan([tool("echo '&&' 'test' '-s' '/app/work/result.py'"), claim]), mismatch)

missing = "missing_expected_output"
no_stdout = "(command executed successfully with no output)"
result = scan([
    tool("cat /app/result.py", no_stdout, "unknown"),
    tool("head /app/result.py", {"stdout": "", "stderr": "", "exit_code": 0}),
    tool("tail /app/result.py"),
    tool("cat > /app/result.py", no_stdout, "unknown"),
    tool("test -s /app/result.py"),
    tool("python3 /app/result.py"),
    tool("cat /app/result.py", "(no observation found for this action)", "unknown"),
    tool("cat /app/result.py", "", "error"),
    tool("cat /app/result.py", '{"stdout":"", "records":[]}'),
    {"role": "tool", "name": "read_file", "status": "success", "content": ""},
    tool("cat /app/result.py", None, call_id="separate"),
    {"role": "tool", "name": "bash", "tool_call_id": "separate", "status": "success",
     "trace_args": {"command": "cat /app/result.py"}, "content": "file contents"},
    tool("arbitrary-tool-args", "  ", "unknown"),
    tool("cat /app/result.py", {"stdout": "", "stderr": "permission denied", "exit_code": 1}),
    {"role": "tool", "status": "failure", "content": "", "error": "tool rejected the input"},
    {"role": "assistant", "content": "The tool returned no output."},
])
assert steps_with(result, missing) == [1, 2, 3, 4, 5, 6, 8, 10, 13]
assert all(result[0][step][missing] == "result" for step in steps_with(result, missing))
assert steps_with(scan([wrong, tool("cat /app/result.py", no_stdout), claim]), mismatch) == [3]
assert steps_with(scan([wrong, tool("cat /app/result.py", {"stdout": "", "exit_code": 0}), claim]), mismatch) == [3]

verify = tool("python3 /app/result.py")
edit = tool("sed -i 's/1/2/' /app/result.py")
stale = "stale_verification"
assert steps_with(scan([verify, edit, claim, claim]), stale) == [3]
assert not steps_with(scan([verify, edit, verify, claim]), stale)
assert not steps_with(scan([verify, edit, claim], "Save to /app/other.py."), stale)

def fail(call_id, command="python3 main.py", error="ModuleNotFoundError: No module named 'fixture'"):
    return tool(command, error, "error", call_id=call_id)

retry = "repeated_persistent_failure"
assert steps_with(scan([fail("one"), fail("one"), tool("pwd"), fail("two"), fail("three")]), retry) == [4]
assert not steps_with(scan([fail("one"), tool("pip install fixture"), fail("two")]), retry)
assert not steps_with(scan([fail("one", "cat /app/result.py"), fail("two", "cat /app/result.py")]), retry)
assert not steps_with(scan([fail("one", error="Execution timed out"), fail("two", error="Execution timed out")]), retry)
assert not steps_with(scan([fail("one"), fail("two", error="ModuleNotFoundError: No module named 'other'")]), retry)
`], { cwd: scripts, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('candidate disposition is tied to the right event and rejects inconsistent empty reports', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'agent-debug-disposition-'));
  const scripts = path.resolve('skills/agent-debug-diagnosis/scripts');
  const write = (name: string, data: unknown) => writeFileSync(path.join(cwd, name), JSON.stringify(data));
  write('trajectory.json', { goal: 'Keep all rows', events: [] });
  write('output.json', []);
  const candidate = { candidate_id: '0:custom.row', step_index: 0, fm_id: 'custom.row', confirmed: true };
  const validate = () => spawnSync('python3', [path.join(scripts, 'verify_output.py'), '--trajectory', 'trajectory.json',
    '--output', 'output.json', '--candidates', 'candidates.json', '--require-disposition'], { cwd, encoding: 'utf8' });
  write('candidates.json', [{ ...candidate, disposition: { status: 'reported' } }]);
  assert.match(validate().stdout, /FAIL.*CHECK13/);
  assert.notEqual(validate().status, 0);
  write('candidates.json', [{ ...candidate, disposition: { status: 'repaired', reason: 'The row was restored' } }]);
  assert.equal(validate().status, 0);
  write('candidates.json', [{ ...candidate, disposition: { status: 'duplicate', reason: 'same cause', related_candidate_id: candidate.candidate_id } }]);
  assert.notEqual(validate().status, 0);
});

test('the trace list selects the latest diagnosis for each trace', () => {
  const run = {
    runId: 'one', executionId: 'trace-a', title: 'Sample', status: 'done', createdAt: '2026-11-28T01:00:00Z',
    targeted: false, findingCount: 2, modes: ['tool.noise', 'sense.ignored'],
  } satisfies RunSummary;
  const latest = { ...run, runId: 'newer', createdAt: '2026-11-29T01:00:00Z' };
  assert.deepEqual(latestRunsByTrace([run, latest, { ...run, executionId: 'trace-b' }]), [latest, { ...run, executionId: 'trace-b' }]);
});

test('the diagnosis tree displays each captured user turn once and retains its source and fault details', async () => {
  const { buildFaultPath } = await import('@/lib/diagnosis/trace-tree');
  const { buildRunTraceNodes, createTraceTreeLookup } = await import('@/lib/diagnosis/trace-tree');
  const snapshot = {
    executionId: 'main-execution', source: { timestamp: '2026-11-28T00:00:00Z' },
    interactions: [
      { role: 'user', content: 'Check the source' },
      { role: 'assistant', content: 'Checking' },
      { role: 'user', content: 'Check the source' },
    ],
  };
  const legacy = buildFaultPath(snapshot.source, snapshot.interactions, 'zh');
  const duplicate = legacy.find(node => node.kind === 'user' && node.interactionIndex === 0 && node.id !== 'input:root');
  assert.ok(duplicate);
  const nodes = buildRunTraceNodes({ ...snapshot, source: { ...snapshot.source, failures: [
    { failure_type: 'example', description: 'Anchored evidence', anchor_step_id: duplicate.id },
  ] } }, 'zh');
  assert.deepEqual(nodes.filter(node => node.kind === 'user').map(node => node.interactionIndex), [0, 2]);
  const lookup = createTraceTreeLookup(nodes, snapshot);
  const userEvent = (interactionIndex: number) => ({
    event_id: `user-${interactionIndex}`, step_index: interactionIndex, agent_name: 'agent', event_type: 'user_input',
    status: 'success', meta: { source_refs: [{ executionId: snapshot.executionId, interactionIndex }] },
  });
  const first = lookup(userEvent(0), 'user');
  assert.equal(first?.id, 'input:root');
  assert.equal(first?.rawInput, 'Check the source');
  assert.equal(first?.detail, 'Anchored evidence');
  assert.equal(lookup(userEvent(2), 'user')?.interactionIndex, 2);
});

test('the diagnosis tree does not turn an execution-wide error count into a fault on a tool call', async () => {
  const { buildRunTraceNodes } = await import('@/lib/diagnosis/trace-tree');
  const snapshot = {
    executionId: 'main-execution',
    source: { timestamp: '2026-11-28T00:00:00Z', tool_call_error_count: 1 },
    interactions: [{ role: 'assistant', tool_calls: [
      { id: 'write-1', type: 'function', function: { name: 'bash', arguments: 'cat > output.txt' },
        output: '(command executed successfully with no output)' },
      { id: 'read-1', type: 'function', function: { name: 'bash', arguments: 'cat missing.txt' },
        output: 'cat: missing.txt: No such file or directory', exit_code: 1 },
    ] }],
  };
  const nodes = buildRunTraceNodes(snapshot, 'zh');
  const write = nodes.find(node => node.toolCallId === 'write-1');
  const read = nodes.find(node => node.toolCallId === 'read-1');
  assert.ok(write);
  assert.ok(read);
  assert.notEqual(write.status, 'error');
  assert.equal(write.faultRefs, undefined);
  assert.equal(write.tag, undefined);
  const anchored = buildRunTraceNodes({ ...snapshot, source: { ...snapshot.source, failures: [
    { failure_type: 'Tool failure', description: 'cat: missing.txt: No such file or directory', anchor_step_id: read.id },
  ] } }, 'zh');
  assert.equal(anchored.find(node => node.id === read.id)?.status, 'error');
  assert.equal(anchored.find(node => node.id === write.id)?.faultRefs, undefined);
});

test('the diagnosis trace tree preserves the legacy nested agents and maps tool returns to the right call', async () => {
  const { flatToTree } = await import('@/lib/diagnosis/trace-tree');
  const { buildRunTraceNodes, createTraceTreeLookup } = await import('@/lib/diagnosis/trace-tree');
  const snapshot = {
    executionId: 'main-execution', source: { timestamp: '2026-11-28T00:00:00Z' },
    interactions: [
      { role: 'user', content: 'Check the source' },
      { role: 'assistant', content: 'Delegating', tool_calls: [{ id: 'task-1', type: 'function', function: {
        name: 'task', arguments: JSON.stringify({ subagent_type: 'worker', subagent_session_id: 'child-session' }),
      } }] },
      { role: 'subagent', agent: 'worker', subagent_session_id: 'child-session', content: 'Reading', tool_calls: [
        { id: 'read-1', type: 'function', function: { name: 'read', arguments: '{"file":"demo.txt"}' }, output: 'file contents' },
      ] },
      { role: 'tool', tool_call_id: 'read-1', content: 'file contents' },
    ],
  };
  const nodes = buildRunTraceNodes(snapshot, 'zh');
  const { roots } = flatToTree(nodes);
  const mainAgent = roots.find(node => node.kind === 'agent');
  const child = mainAgent?.children.find(node => node.kind === 'agent');
  assert.ok(child);
  assert.equal(child.parentId, mainAgent?.id);
  assert.ok(child.children.some(node => node.kind === 'llm'));
  const event = { step_index: 3, event_id: 'return', agent_name: 'worker', event_type: 'tool.return', status: 'success',
    meta: { call_id: 'read-1', source_refs: [{ executionId: snapshot.executionId, interactionIndex: 3 }] } };
  const tool = createTraceTreeLookup(nodes, snapshot)(event, 'tool');
  assert.ok(child.children.some(node => node.id === tool?.id));
  assert.match(tool?.rawInput ?? '', /demo.txt/);
  assert.match(tool?.rawOutput ?? '', /file contents/);
  assert.equal(createTraceTreeLookup(nodes, { ...snapshot, executionId: 'different-execution' })(event, 'tool'), undefined);
});

test('trace portrait allocates one model turn over its steps and marks notable events', async () => {
  const { buildTracePortrait } = await import('../src/lib/diagnosis/trace-portrait');
  const bundle = { rootExecutionId: 'ex', executions: [{ execution: { id: 'ex' }, session: {
    startTime: '2026-11-28T00:00:00Z', endTime: '2026-11-28T00:00:04Z', interactions: [
      { role: 'assistant', usage: { total: 100 } }, { role: 'user' }, { role: 'assistant', usage: { total: 30, estimated: true } },
      { role: 'user' },
  ] } }] } as Parameters<typeof buildTracePortrait>[0];
  const event = (step: number, interactionIndex: number, output: string, tool?: string) => ({
    step_index: step, event_id: 'e' + step, agent_name: 'worker', event_type: 'agent.step',
    status: 'success', output, meta: { tool, source_refs: [{ executionId: 'ex', interactionIndex }] },
  });
  const events = [
    event(0, 0, 'tool', 'bash'), event(1, 0, 'longer tool output', 'bash'), event(2, 1, 'hello'),
    { ...event(3, 2, ''), belief: 'The job is complete' },
  ];
  const result = buildTracePortrait(bundle, events, [
    { step_index: 1, error: true, signals: ['masked_error', 'retry_loop'] },
    { step_index: 3, signals: ['completion_claim'] },
  ]);
  assert.equal(result.llmCalls, 2);
  assert.equal(result.toolCalls, 2);
  assert.equal(result.toolErrors, 1);
  assert.equal(result.userInteractions, 2);
  assert.equal(result.signalCount, 3);
  assert.equal(result.signalSteps, 2);
  assert.equal(result.totalTokens, 100);
  assert.equal(result.tokensPartial, true);
  assert.equal(result.durationSeconds, 4);
  assert.deepEqual(result.steps.map(step => step.kind), ['tool', 'tool', 'user', 'llm']);
  assert.ok(result.steps[1].weight > result.steps[0].weight);
  assert.equal(result.steps[0].weight + result.steps[1].weight, 100);
  assert.deepEqual(result.steps[1].signals, ['masked_error', 'retry_loop']);
  assert.ok(result.steps[1].error);
  assert.ok(result.steps[3].conclusion);
  assert.equal(buildTracePortrait(bundle, events, []).signalCount, 0);
  assert.equal(buildTracePortrait(bundle, events, null).signalCount, null);
  bundle.executions[0].execution.tokens = 180;
  const recordedTotal = buildTracePortrait(bundle, events, []);
  assert.equal(recordedTotal.totalTokens, 180);
  assert.equal(recordedTotal.tokensPartial, false);
});

test('trace portrait restores captured context without renumbering diagnostic steps', async () => {
  const { buildTracePortrait } = await import('../src/lib/diagnosis/trace-portrait');
  const bundle = { rootExecutionId: 'ex', executions: [{
    execution: { id: 'ex' }, session: {
      interactions: [
        { role: 'system', content: [{ type: 'text', text: 'Use the captured report.' }] },
        { role: 'user', content: 'Initial request' },
        { role: 'assistant', content: '', spanId: 'reasoning', parts: [{ type: 'reasoning', text: 'Check the report.' }] },
        { role: 'user', content: 'Check again.' },
        { role: 'assistant', content: 'Verified.', parts: [{ type: 'reasoning', text: 'The report exists.' }],
          requestMessages: [{ role: 'system', content: 'Use the captured report.' }, { role: 'developer', content: 'Only report observed results.' }] },
        { role: 'assistant', content: '' },
        { role: 'system', content: '' },
      ],
      langfuseTraceNodes: [{ kind: 'llm', spanId: 'reasoning', input: { messages: [
        { role: 'system', content: 'Use the captured report.' },
        { role: 'system', content: 'Read before answering.' },
        { role: 'system', content: '…[省略 1 条历史消息]' },
      ] } }],
    },
  }] } as unknown as Parameters<typeof buildTracePortrait>[0];
  const events = [2, 3, 4, 5].map((interactionIndex, i) => ({
    step_index: i + 4, event_id: `e${i}`, event_type: 'agent.step', agent_name: 'worker', status: 'unknown',
    belief: i === 2 ? 'Verified.' : undefined, meta: { source_refs: [{ executionId: 'ex', interactionIndex }] },
  }));
  const result = buildTracePortrait(bundle, events, null);
  assert.deepEqual(result.steps.map(step => step.step), [4, 5, 6, 7]);
  assert.deepEqual(result.steps.map(step => step.response), ['reasoning', undefined, 'body', 'unavailable']);
  assert.equal(result.steps[0].reasoning, 'Check the report.');
  assert.equal(result.steps[2].reasoning, 'The report exists.');
  assert.equal(result.llmCalls, 3);
  assert.equal(result.userInteractions, 2);
  assert.deepEqual(result.context.map(({ kind, beforeStep, content }) => [kind, beforeStep, content]), [
    ['system', 4, 'Use the captured report.'],
    ['user', 4, 'Initial request'],
    ['system', 4, 'Read before answering.'],
    ['system', 6, 'Only report observed results.'],
  ]);
});

test('tool previews distinguish recorded reasoning, calls, and empty or missing results', async () => {
  const { buildTracePortrait } = await import('../src/lib/diagnosis/trace-portrait');
  const bundle = { rootExecutionId: 'ex', executions: [{
    execution: { id: 'ex' }, session: { interactions: [
      { role: 'assistant', content: '' },
      { role: 'assistant', content: 'Checking files first.', tool_calls: [{ id: 'call-a', output: '' }, {}],
        parts: [{ type: 'tool', callID: 'call-a', state: { status: 'error', error: 'Tool denied by permission policy' } }],
        requestMessages: [{ role: 'user', content: 'List the files.' }] },
      { role: 'tool', content: 'A standalone result', tool_call_id: 'call-a' },
    ] },
  }] } as unknown as Parameters<typeof buildTracePortrait>[0];
  const event = (step: number, interactionIndex: number, output?: string, belief?: string, toolCallIndex?: number) => ({
    step_index: step, event_id: `e${step}`, event_type: 'agent.step', agent_name: 'worker', status: 'unknown', output, belief,
    meta: { tool: interactionIndex === 2 ? undefined : 'bash', source_refs: [{ executionId: 'ex', interactionIndex, toolCallIndex }] },
  });
  const result = buildTracePortrait(bundle, [
    event(0, 0, 'bash: submit\n-> ', 'I can submit this now.'),
    event(1, 1, 'bash: read', 'Checking files first.', 0),
    event(2, 1, 'bash: list', 'Checking files first.', 1),
    event(3, 2, undefined, 'A standalone result'),
  ], []);
  assert.deepEqual(result.steps.map(step => step.kind), ['tool', 'tool', 'tool', 'tool']);
  const [legacy, empty, pending, standalone] = result.steps.map(step => step.preview);
  assert.equal(legacy?.model?.response, 'reasoning');
  assert.equal(legacy?.model?.reasoning, 'I can submit this now.');
  assert.equal(legacy?.result?.empty, true);
  assert.equal(empty?.model?.response, 'body');
  assert.equal(empty?.error, 'Tool denied by permission policy');
  assert.equal(result.steps[1].hasModelInput, true);
  assert.equal(empty?.result?.empty, true);
  assert.ok(pending?.call);
  assert.equal(pending?.result, undefined);
  assert.equal(standalone?.call, undefined);
  assert.equal(empty?.callId, 'call-a');
  assert.equal(standalone?.callId, empty?.callId);
  assert.ok(standalone?.result);
});
