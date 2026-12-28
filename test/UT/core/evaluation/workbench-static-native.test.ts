import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { WorkbenchStaticReviewModel } from '../../../../packages/core/evaluation/interfaces/internal/workbench-static-check';
import { checkModelFinish } from '../../../../packages/core/foundation/model-config/model-configuration-input';
import { scanWorkbenchStatic } from '../../../../packages/core/evaluation/application/workbench-static-check';
import { reviewWorkbenchStatic } from '../../../../packages/core/evaluation/application/workbench-static-review';
import { createNativeWorkbenchQuality } from '../../../../packages/core/evaluation/application/workbench-quality-native';
import { createWorkbenchQualityRecords } from '../../../../packages/core/evaluation/adapters/workbench-quality-postgresql';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';

const context = { projectId: 'default', workspaceId: 'default', principalId: 'fixture', requestId: 'static-review' };
const sampleFiles = { 'SKILL.md': '---\nname: order-helper\ndescription: Report the order status.\n---\n# Status\n' };
function completeScores(prompt: string) {
  const dimensions = /^Dimensions: ([a-z, ]+)$/m.exec(prompt)![1].split(', ');
  return JSON.stringify({ detailed_evaluation: dimensions.map(dimension => ({
    dimension, score: 5, justification: 'Checked the input.', issues: [],
  })) });
}

test('published Skill checks reuse persisted scores without reading old drafts or repair records', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'skill-static-'));
  const database = join(directory, 'platform.sqlite');
  const schema = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, schema);
  const fixture = new DatabaseSync(database);
  try {
    const insert = fixture.prepare(`INSERT INTO workbench_quality_records
      (project_id, workspace_id, owner_id, record_id, record_kind, asset_name, asset_version,
       session_id, content_digest, status, state_json)
      VALUES ('default', 'default', 'fixture', ?, ?, 'order-helper', 1, ?, 'old', 'completed', ?)`);
    insert.run('legacy-draft', 'static', 'retired', '{"kind":"static","id":"legacy-draft"}');
    insert.run('legacy-repair', 'repair', 'retired', '{"kind":"repair","id":"legacy-repair"}');
  } finally {
    fixture.close();
  }
  const runner = createSqliteRunner(database, schema);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const records = createWorkbenchQualityRecords(runner);
  const asset = { name: 'order-helper', version: 1 };
  const service = createNativeWorkbenchQuality({
    records,
    getSkillVersion: async () => ({ skill: { id: asset.name, revision: '1', digest: 'v1' },
      content: sampleFiles['SKILL.md'], files: Object.keys(sampleFiles), fileContents: sampleFiles }),
    staticReviewModel: async () => undefined,
  });
  assert.equal((await service.getStaticEvaluation(context, asset)).gate.state, 'not_started');
  await assert.rejects(records.get(context, 'legacy-repair'),
    error => error instanceof ApplicationError && error.definition.code === 'WORKBENCH_QUALITY_NOT_FOUND');
  const result = await service.runStaticEvaluation(context, asset, false, 'check');
  const replay = await service.runStaticEvaluation(context, asset, false, 'check');
  assert.equal(replay.reused, true);
  assert.equal(replay.task.resultId, result.task.resultId);
  assert.equal((await service.getStaticEvaluation(context, asset)).evaluation?.id, result.task.resultId);
  const history = await records.list(context, { kind: 'static', asset, limit: 10 });
  assert.deepEqual(history.map(row => row.id), [result.task.resultId]);
});

test('a truncation after 116 seconds still permits one full retry without modifying the input', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempts: number[] = [];
  const model: WorkbenchStaticReviewModel = { revision: 'fixture', async complete(scope, prompt, attempt, timeoutMs) {
    attempts.push(attempt);
    assert.equal(timeoutMs, 120_000);
    assert.equal(JSON.parse(prompt.split('\n').at(-1)!).skill, sampleFiles['SKILL.md']);
    if (attempt === 1) {
      await new Promise(resolve => setTimeout(resolve, 116_262));
      checkModelFinish('length', 16_384);
    }
    assert.match(prompt, /Use concise justifications/);
    await new Promise(resolve => setTimeout(resolve, 10_000));
    scope.signal!.throwIfAborted();
    return completeScores(prompt);
  } };
  const result = reviewWorkbenchStatic(context, model, sampleFiles, scanWorkbenchStatic(sampleFiles));
  t.mock.timers.tick(116_262);
  await setImmediate();
  assert.equal(attempts.filter(attempt => attempt === 2).length, 9);
  t.mock.timers.tick(10_000);
  assert.equal(Object.keys((await result).scores).length, 6);
  assert.equal(attempts.length, 18);
});

test('a slow sibling does not invalidate complete groups, but missing scores, cancellation and model changes fail closed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  async function run(mode: 'partial' | 'missing' | 'abort' | 'changed') {
    const caller = new AbortController();
    let securitySamples = 0;
    const model: WorkbenchStaticReviewModel = { revision: 'fixture', async complete(scope, prompt) {
      if (!prompt.includes('Dimensions: security') || (++securitySamples > 1 && mode !== 'missing')) return completeScores(prompt);
      if (mode === 'changed') throw new ApplicationError({ code: 'MODEL_CONFIGURATION_CHANGED', category: 'conflict',
        safeMessage: 'Changed', retryable: false });
      return new Promise<string>((_, reject) => {
        scope.signal!.addEventListener('abort', () => reject(scope.signal!.reason), { once: true });
      });
    } };
    const review = reviewWorkbenchStatic({ ...context, signal: caller.signal }, model, sampleFiles, scanWorkbenchStatic(sampleFiles));
    if (mode === 'changed') return review;
    await setImmediate();
    if (mode === 'abort') caller.abort(new Error('caller cancelled'));
    else t.mock.timers.tick(240_000);
    return review;
  }
  assert.equal(Object.keys((await run('partial')).scores).length, 6);
  await assert.rejects(run('missing'), (err: unknown) => err instanceof ApplicationError &&
    err.definition.code === 'WORKBENCH_STATIC_MODEL_TIMEOUT' && err.definition.retryable);
  await assert.rejects(run('abort'), /caller cancelled/);
  await assert.rejects(run('changed'), (err: unknown) => err instanceof ApplicationError &&
    err.definition.code === 'MODEL_CONFIGURATION_CHANGED');
});

test('native static checks derive scores from recorded Skill metadata and combine rule findings with median model scores', async () => {
  const files = { 'SKILL.md': '---\nname: order-helper\n---\n# Report order status\n' };
  const initial = scanWorkbenchStatic(files);
  assert.deepEqual(initial.scores, { structure: 75, security: 100 });
  assert.equal(initial.highIssueCount, 1);
  assert.equal(initial.issues[0].id, 'frontmatter-missing-description:SKILL.md:1');
  const repaired = scanWorkbenchStatic({ 'SKILL.md': '---\nname: order-helper\ndescription: >\n  Report actual status and\n  explain when the order is missing.\n---\n# Status\n' });
  assert.deepEqual(repaired.scores, { structure: 100, security: 100 });
  assert.equal(repaired.highIssueCount, 0);
  assert.equal(repaired.declaredName, 'order-helper');
  let instructionSamples = 0;
  let securityCalls = 0;
  const model = { revision: 'fixture', async complete(_context: unknown, prompt: string) {
    const dimensions = /^Dimensions: ([a-z, ]+)$/m.exec(prompt)![1].split(', ');
    if (dimensions.includes('security') && ++securityCalls === 1) checkModelFinish('length', 8192);
    return JSON.stringify({ detailed_evaluation: dimensions.map(dimension => ({
      dimension, score: dimension === 'instruction' ? [1, 4, 5][instructionSamples++] : 5,
      justification: 'Check the steps used to report the order.', issues: [],
    })) });
  } };
  const report = await reviewWorkbenchStatic(context, model, files, initial);
  assert.equal(securityCalls, 4);
  assert.equal(instructionSamples, 3);
  assert.deepEqual(report.scores, { purpose: 5, structure: 2, instruction: 4, consistency: 5, robustness: 5, security: 5 });
  assert.ok(report.issues.some(item => item.id === 'frontmatter-missing-description:SKILL.md:1'));
  assert.equal(report.issues.find(item => item.source === 'model')?.severity, 'low');
  assert.equal(report.comments.instruction, 'Check the steps used to report the order.');
});

test('native static checks mask every matching credential in model material and do not expose the value in findings', async () => {
  const credentials = Array.from({ length: 25 }, (_, index) => 'fixture-secret-value-' + index.toString().padStart(2, '0'));
  const guide = credentials.map(value => 'password = "' + value + '"').join('\n');
  const files = {
    'SKILL.md': '---\nname: order-helper\ndescription: Report the order status.\n---\n',
    'references/example.txt': guide + '\nsnyk_' + 'x'.repeat(20) + '\n',
    'scripts/order.txt': 'x'.repeat(80_000) + '\nReview the retry limit.\n',
  };
  const scan = scanWorkbenchStatic(files);
  assert.equal(scan.highIssueCount, 21);
  assert.equal(scan.scores.security, 0);
  const modelText = scan.redacted.get('references/example.txt');
  assert.equal(modelText?.match(/\[REDACTED_CREDENTIAL\]/g)?.length, 26);
  for (const value of credentials) {
    assert.equal(modelText?.includes(value), false);
    assert.equal(JSON.stringify(scan.issues).includes(value), false);
  }
  const model = { revision: 'fixture', async complete(_context: unknown, prompt: string) {
    assert.ok(!prompt.includes('snyk_' + 'x'.repeat(20)));
    for (const value of credentials) assert.ok(!prompt.includes(value));
    const dimensions = /^Dimensions: ([a-z, ]+)$/m.exec(prompt)![1].split(', ');
    const material = JSON.parse(prompt.split('\n').at(-1)!);
    assert.ok(material.paths.includes('references/example.txt'));
    assert.match(prompt, /The paths list is the complete file manifest/);
    if (dimensions.includes('purpose')) assert.ok(!Object.hasOwn(material, 'files'));
    else assert.ok(material.files.length > 0);
    return JSON.stringify({ detailed_evaluation: dimensions.map(dimension => ({
      dimension, score: dimension === 'robustness' && prompt.includes('Review the retry limit.') ? 3 : 5,
      justification: 'Verified by the fixture.', issues: [],
    })) });
  } };
  const result = await reviewWorkbenchStatic(context, model, files, scan);
  assert.equal(result.scores.security, 2);
  assert.equal(result.scores.robustness, 3);
});

test('native static checks block duplicate or incorrectly typed metadata fields', () => {
  const duplicate = scanWorkbenchStatic({ 'SKILL.md': '---\nname: order\nname: another\ndescription: true\n---\n' });
  assert.deepEqual(duplicate.issues.map(issue => issue.id),
    ['frontmatter-invalid-name:SKILL.md:1', 'frontmatter-invalid-description:SKILL.md:1']);
  const invalidYaml = scanWorkbenchStatic({ 'SKILL.md': '---\nname: order\ndescription: Report status.\nextras: [first,\n---\n' });
  assert.ok(invalidYaml.issues.some(issue => issue.id === 'frontmatter-invalid-yaml:SKILL.md:1'));
});
