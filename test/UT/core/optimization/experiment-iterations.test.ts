import assert from 'node:assert/strict';
import test from 'node:test';
import { optionalMarkdownSkillFlow, readMarkdownSkillFlow } from '../../../../packages/core/optimization/application/skill-markdown-flow';
import { evaluateRound, selectSources } from '../../../../packages/core/optimization/application/experiment-iterations';

import { createSourceVerification } from '../../../../packages/core/optimization/application/source-verification';
import type { StoredCandidate, VerificationOptions } from '../../../../packages/core/optimization/interfaces/internal/skill-candidates';
import type { SourceFinding } from '../../../../packages/core/optimization/interfaces/skill-optimization-service';
import type { WriteSession } from '../../../../packages/core/foundation/storage/interfaces/transactional/session';
import { filesDigest } from '../../../../packages/core/optimization/validation/skill-workspace-input';

const settings = { maxRounds: 5, goal: 90, early: true, patience: 2, protect: true, sources: ['a', 'b'] };
const run = (id: string, improved: number, regressed: number) => ({
  sourceExperimentId: id, experimentId: 'new-' + id, total: 5, initial: 2,
  passed: 2 + improved - regressed, improved, regressed,
});

test('diagnosis provenance is independent of the required verification experiments', () => {
  const diagnostics = [{ diagnosisId: 'a' }, { diagnosisId: 'b', experimentId: 'reference' }];
  assert.throws(() => selectSources(diagnostics, ['reference']));
  const points = [...diagnostics, { experimentId: 'source' }, { diagnosisId: 'c', experimentId: 'source' }];
  assert.deepEqual(selectSources(points, ['source']), ['source']);
  assert.throws(() => selectSources(points, ['source', 'reference']));
});

test('diagnosis-based verification pins the linked experiment and does not require a saved review', async () => {
  const ctx = { projectId: 'project', workspaceId: 'workspace', principalId: 'owner', requestId: 'request' };
  const files = { 'SKILL.md': 'Original' };
  const asset = { name: 'orders', version: 1, digest: filesDigest(files) };
  const skill = { id: 'skill', revision: '1', digest: asset.digest };
  const finding = (experimentId?: string): SourceFinding => ({
    id: 'finding-' + experimentId, diagnosisId: 'run-' + experimentId, findingIndex: 0, category: 'diagnosis',
    digest: 'evidence', experimentId, caseIds: ['case'], traceIds: ['t'], title: 'check', change: 'fix',
  });
  const trace = finding('trace'), generated = finding('generated'), unlinked = finding();
  const points = [trace, generated, unlinked];
  const records = new Map<string, StoredCandidate>();
  const started: string[] = [];
  let sourceDigest = 'pinned';
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected call'); };
  const options: VerificationOptions = {
    records: {
      async get(_, id) { return records.get(id); },
      async put(_, row) { records.set(row.id, row); return row; },
      async updateWithSession(_, id, f) { return f(records.get(id)!, {} as WriteSession); },
      async update(_, id, f) { return f(records.get(id)!, unexpected); },
      list: unexpected, putIn: unexpected,
    },
    catalog: { async resolveVersion() { return { name: asset.name, version: 1, files }; } },
    async loadDiagnosisPoints(context, name, version, cursor) {
      assert.deepEqual([context, name, version, cursor], [ctx, asset.name, asset.version, 'page-2']);
      return { asset, points: [...points, { ...trace, caseIds: ['wrong'] }, { ...generated, traceIds: ['wrong'] },
        finding('wrong-version'), finding('different')], nextCursor: 'page-3' };
    },
    async diagnosisPoint(_, target, diagnosisId) {
      assert.deepEqual(target, asset);
      return points.find(p => p.diagnosisId === diagnosisId)!;
    },
    runtime: {
      source: unexpected, cancel: unexpected,
      async diagnosisSource(_, id) {
        return { id, name: id, skill: asset.name, version: id === 'wrong-version' ? 2 : 1,
          digest: sourceDigest, traceSource: id === 'trace' ? 'existing' : 'generate',
          failedCases: new Map([['case', 't']]), skillFiles: id === 'different' ? { 'SKILL.md': 'Different' } : undefined };
      },
      async validateTarget(_, target, __, digest) {
        assert.equal(target.sourceExperimentId, 'trace');
        assert.equal(digest, 'pinned');
      },
      async start(_, operation, digest, __, ___, replay) {
        assert.equal(digest, 'pinned');
        assert.equal(!!replay, operation.sourceExperimentId === 'trace');
        started.push(operation.sourceExperimentId);
        return 'new-' + operation.sourceExperimentId;
      },
      async result(_, id, source, digest, _active, threshold, protect) {
        assert.equal(digest, 'pinned');
        assert.equal(threshold, 86);
        assert.equal(protect, true);
        return { score: { ...run(source, 1, 0), experimentId:id, protectedDrops: 0 }, failed:[] };
      },
    },
    async generate(_, input) {
      assert.deepEqual(input.findings, ['check · fix']);
      return { files: { 'SKILL.md': 'Fixed' }, summary:'Fix', restoredPaths:[] };
    },
    inspect: () => ({ highIssueCount: 0 }), assertSafe() {}, async readProof() { return undefined; },
    async enqueue() { return { id:'proof', state:'queued' }; },
  };
  const verification = createSourceVerification(options);
  const { points: linked, nextCursor } = await verification.listDiagnosisPoints(ctx, asset.name, asset.version, 'page-2');
  assert.equal(nextCursor, 'page-3');
  assert.deepEqual(linked.map(p => p.traceSource), ['existing', 'generate', undefined, undefined, undefined, undefined, undefined]);
  const keys = points.map(p => ({ diagnosisId: p.diagnosisId!, findingIndex:0 }));
  const oldRef = { experimentId: 'generated', id: 'finding-generated' };
  for (const invalid of [[oldRef], [keys[0], oldRef], [{ ...keys[0], ...oldRef }]]) {
    await assert.rejects(verification.proposeFromExperiments(ctx, skill, invalid as typeof keys, undefined, 'old'),
      /Invalid Skill workspace field: sourcePoints/);
  }
  assert.equal(records.size, 0);
  const manual = await verification.proposeFromExperiments(ctx, skill, [keys[2]], undefined, 'manual');
  assert.equal(records.get(manual.id)!.verificationMode, 'manual');
  const { id } = await verification.proposeFromExperiments(ctx, skill, keys, undefined, 'auto', 'platform');
  const target = { sourceExperimentId:'trace', agent:'build', executionTarget:'host', agentTimeoutSeconds:60 };
  const plan = { ...settings, maxRounds:1, scoreThreshold:86, sources:['trace', 'generated'], traceTargets:[target] };
  for (const scoreThreshold of [-1, 101, 80.5, NaN]) {
    await assert.rejects(verification.verifyFromExperiments(ctx, id, { ...plan, scoreThreshold }, 'invalid'), /scoreThreshold/);
  }
  await assert.rejects(verification.verifyFromExperiments(ctx, id, { ...plan, sources:['trace'] }, 'missing'));
  await assert.rejects(verification.verifyFromExperiments(ctx, id, { ...plan, traceTargets:[] }, 'target'));
  sourceDigest = 'changed';
  await assert.rejects(verification.verifyFromExperiments(ctx, id, plan, 'stale'));
  sourceDigest = 'pinned';
  points[0] = { ...trace, digest: 'changed' };
  await assert.rejects(verification.verifyFromExperiments(ctx, id, plan, 'stale-diagnosis'));
  points[0] = trace;
  const proof = await verification.verifyFromExperiments(ctx, id, plan, 'verify');
  const result = await verification.run(ctx, id, proof.id);
  assert.equal(result.passed, true);
  assert.equal(records.get(id)?.workflow?.settings?.scoreThreshold, 86);
  assert.equal(records.get(id)?.workflow?.rounds[0].protectedDrops, 0);
  assert.deepEqual(started, ['trace', 'generated']);
});

test('only the selected sources can cover a finding, duplicate cases in separate experiments count separately', () => {
  const points = [{ experimentId: 'a', id: 'f1' }, { experimentId: 'b', id: 'f2' }];
  assert.throws(() => selectSources(points, ['a']));
  assert.throws(() => selectSources(points, ['a', 'b', 'c']));
  assert.throws(() => selectSources(points, ['a', 'a', 'b']));
  assert.deepEqual(selectSources(points, ['b', 'a']), ['b', 'a']);
  assert.throws(() => evaluateRound(settings, [], [run('a', 3, 0)], 'incomplete'));
  const first = evaluateRound(settings, [], [run('a', 2, 0), run('b', 1, 0)], 'better');
  assert.equal(first.current.total, 10);
  assert.equal(first.current.passed, 7);
  assert.equal(first.bestRound, 1);
  assert.equal(first.stop, undefined);
  const second = evaluateRound(settings, [first.current], [run('a', 3, 1), run('b', 3, 0)], 'new regression');
  assert.equal(second.bestRound, 1);
  assert.equal(second.stop, undefined);
  const third = evaluateRound(settings, [first.current, second.current], [run('a', 3, 0), run('b', 2, 0)], 'fix');
  assert.equal(third.stop, 'goal');
  assert.equal(third.bestRound, 3);
  const flat = evaluateRound(settings, [first.current, second.current], [run('a', 2, 0), run('b', 1, 0)], 'flat');
  assert.equal(flat.stop, 'stalled');
  assert.equal(flat.bestRound, 1);
});

test('one round stops, zero improvement does not qualify, disabling protection still requires net improvement', () => {
  const once = { ...settings, maxRounds: 1, sources: ['a'] };
  assert.equal(evaluateRound(once, [], [run('a', 1, 1)], 'same').bestRound, undefined);
  assert.equal(evaluateRound(once, [], [run('a', 2, 1)], 'regressed').bestRound, undefined);
  const result = evaluateRound({ ...once, protect: false }, [], [run('a', 2, 1)], 'mixed');
  assert.equal(result.stop, 'limit');
  assert.equal(result.bestRound, 1);
});

test('a protected evaluator drop blocks a higher pass rate, goal stop and promotion of that round', () => {
  const plan = { ...settings, scoreThreshold: 80, patience: 0 };
  const safe = (id: string, gains: number) => ({ ...run(id, gains, 0), protectedDrops: 0 });
  const dropped = [{ ...safe('a', 3), protectedDrops: 1, protectedCaseIds: ['a1'] },
    { ...safe('b', 3), protectedDrops: 2, protectedCaseIds: ['a1', 'b2'] }];
  const blocked = evaluateRound(plan, [], dropped, 'all pass but lower scores');
  assert.equal(blocked.current.passed, 10);
  assert.equal(blocked.current.regressed, 0);
  assert.equal(blocked.current.protectedDrops, 3);
  assert.equal(blocked.bestRound, undefined);
  assert.equal(blocked.stop, undefined);
  const allowed = evaluateRound({ ...plan, protect: false }, [], dropped, 'protection off');
  assert.equal(allowed.bestRound, 1);
  assert.equal(allowed.stop, 'goal');
  const first = evaluateRound(plan, [], [safe('a', 2), safe('b', 1)], 'eligible');
  const second = evaluateRound(plan, [first.current], dropped, 'blocked');
  assert.equal(second.bestRound, 1);
  assert.equal(second.stop, undefined);
  const last = evaluateRound(plan, [first.current, second.current], [safe('a', 3), safe('b', 2)], 'on target');
  assert.equal(last.bestRound, 3);
  assert.equal(last.stop, 'goal');
  assert.equal(evaluateRound({ ...plan, maxRounds: 1 }, [], dropped, 'single').bestRound, undefined);
});

test('equivalent findings require each supporting experiment exactly once', () => {
  const finding = { title: '物流缺失', category: 'business', change: '返回无法确认' };
  const first = { ...finding, experimentId: 'a', id: 'p1' };
  const second = { ...finding, experimentId: 'b', id: 'p2' };
  assert.throws(() => selectSources([first, second], ['b']));
  assert.throws(() => selectSources([first, second], ['a', 'a']));
  assert.deepEqual(selectSources([first, second, first], ['b', 'a']), ['b', 'a']);
});

test('a verified Skill can be published without an ordered procedure, explicit flow parsing remains strict', () => {
  const time = '2026-12-17T10:00:00Z';
  const rules = '# 订单\n物流状态不明时返回无法确认。\n~~~\n1. 示例，不能当作流程。\n~~~';
  assert.deepEqual(optionalMarkdownSkillFlow(rules, time), { parsed: false });
  assert.throws(() => readMarkdownSkillFlow(rules, time), /ordered procedure/);
  const steps = rules + '\n1. 确认订单号\n2. 检查交运记录';
  assert.deepEqual(optionalMarkdownSkillFlow(steps, time), readMarkdownSkillFlow(steps, time));
  assert.equal(readMarkdownSkillFlow(steps, time).flow.steps.length, 2);
});
