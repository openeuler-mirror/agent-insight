import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiRequestError, errorMessage } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { createOptimizationClient } from '../../../../../apps/web/src/lib/api/modules/optimization/optimization';
import { createOptimizationWorkspaceReader, optimizationNameFromSegment } from '../../../../../apps/web/src/lib/modules/optimization/skill-optimization-workspace';
import type { OptimizationPlan } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-optimization-session';

test('decodes one Skill route segment and rejects malformed, nested or unsafe encodings', () => {
  for (const name of ['新会话-0cd4e557', '排查 Disk 1.0', 'checking-security']) {
    assert.equal(optimizationNameFromSegment(encodeURIComponent(name)), name);
    assert.equal(optimizationNameFromSegment(name), name);
  }
  for (const invalid of ['%E6%96', 'A%2FB', 'A%5CB', '%25E6%2596%25B0', '..', '%20', 'a'.repeat(129)]) {
    assert.equal(optimizationNameFromSegment(invalid), undefined);
  }
});

test('opens a workbench repair using the v0 files and findings from its own evaluation', async () => {
  const signal = new AbortController().signal;
  const name = '新会话-0cd4e557';
  const files = { 'SKILL.md': 'original', 'references/a.md': 'example' };
  const repairId = 'wb-native-repair-A';
  const session = { id: 'wb/1', title: '新会话', skillName: name, workVersion: 0, source: 'generated', stage: 'ready',
    updatedAt: '2026-12-12T00:00:00Z', optSessionId: repairId, files, messages: [],
    tasks: [{ type: 'optimization', resultId: repairId, targetRef: 'scan-A' }] };
  const evaluation = { id: 'scan-A', scores: {}, issues: [
    { id: '1', summary: 'First', severity: 'high', dimension: 'security', evidence: 'line 1', suggestedFix: 'Check input' },
    { id: '2', summary: 'Second', severity: 'low', dimension: 'structure' },
    { id: '3', summary: 'Third', severity: 'high', dimension: 'robustness' },
  ] };
  const paths: string[] = [];
  const reader = createOptimizationWorkspaceReader(async (url, init) => {
    assert.equal(init?.signal, signal);
    paths.push(String(url));
    return Response.json(String(url).includes('/evaluations?') ?
      { skillName: name, version: 0, gate: { state: 'blocked' }, evaluation } : { session });
  });
  const snapshot = await reader.source('p', name, 0, repairId, session.id, signal);
  assert.equal(snapshot.kind, 'snapshot');
  assert.deepEqual(snapshot.files, files);
  assert.equal(snapshot.sessionId, repairId);
  const plan: OptimizationPlan = { id: 'repair:plan', status: 'applied', items: [
    { id: '1', title: 'First', rank: 1, route: 'core', status: 'applied', targetFile: 'SKILL.md', rationale: 'Check input' },
    { id: '3', title: 'Third', rank: 2, route: 'core', status: 'pending' },
  ] };
  const points = await reader.points('p', name, 0, snapshot, signal, plan);
  assert.deepEqual(points.map(point => point.id), ['1', '3']);
  assert.equal(points[0].category, 'security');
  assert.equal(points[0].evidence, 'line 1');
  assert.equal(points[0].improvementSuggestion, 'Check input');
  assert.deepEqual(paths, [
    '/v1/projects/p/optimization/skill-workbench/sessions/wb%2F1',
    '/v1/projects/p/evaluation/skill-workbench/skills/' + encodeURIComponent(name) + '/versions/0/evaluations?sessionId=wb%2F1',
  ]);
  evaluation.id = 'scan-B';
  const historical = await reader.points('p', name, 0, snapshot, signal, plan);
  assert.equal(historical[0].evidence, undefined);
  assert.equal(historical[0].category, 'SKILL.md');
  assert.equal(historical[0].improvementSuggestion, 'Check input');
  await assert.rejects(reader.points('p', name, 0, snapshot, signal), { key: 'optimization.workspace.snapshotMismatch' });
  assert.equal((await reader.source('p', name, 0, undefined, session.id, signal)).sessionId, repairId);
  await assert.rejects(reader.source('p', name, 0, repairId, undefined, signal), { key: 'optimization.workspace.missingWorkbench' });
  await assert.rejects(reader.source('p', name, 0, 'wb-native-repair-B', session.id, signal), { key: 'optimization.workspace.snapshotMismatch' });
  await assert.rejects(reader.source('p', 'other', 0, repairId, session.id, signal), { key: 'optimization.workspace.snapshotMismatch' });
  session.workVersion = 1;
  await assert.rejects(reader.source('p', name, 0, repairId, session.id, signal), { key: 'optimization.workspace.snapshotMismatch' });
});

test('published optimization keeps the catalog baseline and version-scoped points even with a return link', async () => {
  const name = '磁盘诊断';
  const signal = new AbortController().signal;
  const paths: string[] = [];
  const reader = createOptimizationWorkspaceReader(async url => {
    paths.push(String(url));
    if (String(url).includes('/by-name?')) return Response.json({ name, description: '', activeVersion: 2, versions: [{ version: 1 }] });
    if (String(url).endsWith('/evaluations')) return Response.json({ skillName: name, version: 1, gate: { state: 'blocked' },
      evaluation: { id: 'scan-2', scores: {}, issues: [{ id: 'same-id', severity: 'high', summary: 'New', evidence: 'different issue' }] } });
    if (String(url).includes('/optimization-points?')) return Response.json({ issues: [
      { id: 'low', severity: 'low' }, { id: 'done', severity: 'high', resolvedAt: 'yesterday' }, { id: 'high', severity: 'high' },
    ] });
    return Response.json({ content: 'v1', fileContents: { 'ref.md': 'ref' }, skill: { id: 's', revision: '1', digest: 'digest' } });
  });
  const published = await reader.source('p', name, 1, 'opt-1', 'workbench', signal);
  assert.equal(published.kind, 'published');
  assert.equal(published.sessionId, 'opt-1');
  assert.deepEqual(published.files, { 'SKILL.md': 'v1', 'ref.md': 'ref' });
  assert.deepEqual((await reader.points('p', name, 1, published, signal)).map(item => item.id), ['high', 'low', 'done']);
  const repair = await reader.points('p', name, 1, published, signal, {
    id: 'repair:plan', status: 'applied', items: [{ id: 'same-id', rank: 1, title: 'Old', route: 'core', status: 'applied' }],
  });
  assert.deepEqual(repair.map(item => item.summary), ['Old']);
  assert.equal(repair[0].evidence, undefined);
  const encoded = encodeURIComponent(name);
  assert.deepEqual(paths, [
    '/v1/projects/p/optimization/skills/by-name?name=' + encoded,
    '/v1/projects/p/optimization/skills/' + encoded + '/versions/1?includeFiles=true',
    '/v1/projects/p/optimization/skill-library/' + encoded + '/optimization-points?version=1&includeResolved=true',
    '/v1/projects/p/evaluation/skill-workbench/skills/' + encoded + '/versions/1/evaluations',
  ]);
});

test('loads Skill versions, project-scoped file paths and optimization points', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const client = createOptimizationClient(async (input, init) => {
    calls.push(String(input));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, controller.signal);
    return Response.json({});
  });
  await client.listSkills('p/1', controller.signal, 'next/page');
  await client.getVersion('p/1', 'team/skill', 2, controller.signal);
  await client.getFile('p/1', 'team/skill', 2, 'docs/测试.md', controller.signal);
  await client.listPoints('p/1', 'team/skill', 2, controller.signal);
  assert.deepEqual(calls, [
    '/v1/projects/p%2F1/optimization/skills?cursor=next%2Fpage',
    '/v1/projects/p%2F1/optimization/skills/team%2Fskill/versions/2',
    '/v1/projects/p%2F1/optimization/skills/team%2Fskill/versions/2/files/docs%2F%E6%B5%8B%E8%AF%95.md',
    '/v1/projects/p%2F1/optimization/skill-library/team%2Fskill/optimization-points?version=2&includeResolved=true',
  ]);
});

test('submits the pinned Skill revision and shows identifiers for backend failures', async () => {
  const error = { code: 'DIAGNOSIS_NOT_READY', error_id: 'error-1', request_id: 'request-1', message: '诊断未完成', retryable: false };
  const skill = { id: 'skill-2', revision: 'v2', digest: 'sha256:digest' };
  const client = createOptimizationClient(async (input, init) => {
    assert.equal(input, '/v1/projects/p/optimization/candidates');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'submit-2');
    assert.deepEqual(JSON.parse(String(init?.body)), { diagnosisId: 'diagnosis-1', skill });
    return Response.json(error, { status: 409 });
  });
  await assert.rejects(client.proposeCandidate('p', 'diagnosis-1', skill, 'submit-2'), (failure: unknown) => {
    assert.ok(failure instanceof ApiRequestError);
    assert.match(errorMessage(failure), /DIAGNOSIS_NOT_READY.*error-1.*request-1/);
    return true;
  });
});

test('rejects non-canonical file paths before requesting a preview', async () => {
  const client = createOptimizationClient(async () => {
    assert.fail('unexpected request');
  });
  await assert.rejects(client.getFile('p', 'skill', 1, '../SKILL.md'), /WEB_INVALID_FILE_PATH/);
});

test('retains managed Skill filters, file snapshots, explicit public source, and version statistics on their canonical routes', async () => {
  const paths: string[] = [];
  const api = createOptimizationClient(async url => {
    paths.push(String(url));
    return Response.json({});
  });
  await api.listSkills('p 1', undefined, undefined, { search: 'Agent tests', category: 'Quality', source: 'generated', page: 2, pageSize: 9 });
  await api.getVersion('p 1', 'Skill', 0, undefined, true);
  await api.getFile('p 1', 'Skill', 0, 'docs/手册.md', undefined, null);
  await api.listVersionStatistics('p 1', 'Skill');

  const base = '/v1/projects/p%201/optimization/skills';
  assert.deepEqual(paths, [
    base + '?search=Agent+tests&category=Quality&source=generated&page=2&pageSize=9',
    base + '/Skill/versions/0?includeFiles=true',
    base + '/Skill/versions/0/files/docs%2F%E6%89%8B%E5%86%8C.md?sourceOwner=',
    base + '/Skill/versions',
  ]);
});
