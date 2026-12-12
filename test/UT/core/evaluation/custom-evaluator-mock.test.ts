import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCustomEvaluatorMock } from '../../../../packages/core/evaluation/adapters/custom-evaluator-mock';
import { parseCustomEvaluator } from '../../../../packages/core/evaluation/validation/custom-evaluator-input';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCustomEvaluatorCatalogue } from '../../../../packages/core/evaluation/application/custom-evaluator-catalogue';
import { createCustomEvaluatorPostgresql } from '../../../../packages/core/evaluation/adapters/custom-evaluator-postgresql';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';

const actor = { projectId: 'p', principalId: 'author', requestId: 'request' };
const code = (value: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === value;
const evaluator = parseCustomEvaluator({
  id: 'sample-id', name: 'sample_evaluator', description: '', category: 'traj', status: 'draft',
  evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Check each step', skills: [{ kind: 'library', name: 'sample', version: 1 }] },
});

test('custom evaluators publish v1 on creation and preserve published history when edited', async () => {
  const service = createCustomEvaluatorMock();
  const empty = await service.list(actor);
  assert.deepEqual(empty.evaluators, []);
  const written = await service.replace(actor, [evaluator], empty.revision);
  await assert.rejects(service.replace(actor, [], empty.revision), code('CUSTOM_EVALUATOR_REVISION_CONFLICT'));
  assert.equal((await service.list({ ...actor, principalId: 'someone-else' })).evaluators.length, 0);
  const created = await service.versions(actor, evaluator.id);
  assert.equal(created.publishedVersion, 1);
  assert.equal(created.selected.evaluator.status, 'ready');
  assert.deepEqual(created.versions.map(ref => ref.id), ['v1']);
  const published = await service.publish(actor, evaluator.id, {
    evaluator, baseVersion: created.selected.version, note: 'second revision',
  }, written.revision);
  assert.equal(published.publishedVersion, 2);
  assert.equal(published.selected.evaluator.status, 'ready');
  const previous = await service.versions(actor, evaluator.id, created.selected.id);
  assert.equal(previous.readOnly, true);
  assert.deepEqual(previous.selected, created.selected);
  await assert.rejects(service.publish(actor, evaluator.id, {
    evaluator, baseVersion: created.selected.version,
  }, published.revision), code('CUSTOM_EVALUATOR_REVISION_CONFLICT'));
  await service.replace(actor, [], published.revision);
  await assert.rejects(service.versions(actor, evaluator.id), code('CUSTOM_EVALUATOR_NOT_FOUND'));
});


test('local Skill attachments preserve versioned previews and reject invalid paths', async () => {
  const app = createCustomEvaluatorMock();
  const owner = { projectId: 'skill-upload', principalId: 'u1', requestId: 'r1' };
  const other = { ...owner, principalId: 'u2' };
  const bytes = new TextEncoder().encode('---\nname: order-agent\n---\n# Safe preview\n');
  await assert.rejects(app.stageSkill(owner, [{ path: 'safe/../SKILL.md', bytes }]), { name: 'ApplicationError' });
  const staged = await app.stageSkill(owner, [
    { path: 'safe/SKILL.md', bytes },
    { path: 'safe/asset.bin', bytes: new Uint8Array([0, 3, 0, 250]) },
  ]);
  assert.equal(staged.name, 'order-agent');
  assert.equal(staged.files[1].text, false);
  assert.equal((await app.readStagedSkill(owner, staged.importToken, 'SKILL.md')).file?.content, new TextDecoder().decode(bytes));
  await assert.rejects(app.readStagedSkill(other, staged.importToken), { name: 'ApplicationError' });
  await assert.rejects(app.readStagedSkill(owner, staged.importToken, '../SKILL.md'), { name: 'ApplicationError' });

  const evaluator = {
    id: 'fixture', name: 'ScoreOrders', description: '', category: 'res' as const, status: 'draft' as const,
    evaluatorType: 'LLM' as const, llmConfig: { systemPrompt: 'Grade answer', skills: [
      { kind: 'local' as const, name: staged.name, importToken: staged.importToken },
    ] },
  };
  await app.replace(owner, [evaluator], '0');
  const saved = await app.versions(owner, evaluator.id);
  assert.equal(saved.publishedVersion, 1);
  assert.equal(saved.selected.evaluator.evaluatorType, 'LLM');
  if (saved.selected.evaluator.evaluatorType === 'LLM') {
    assert.equal(saved.selected.evaluator.llmConfig.skills?.[0].kind, 'snapshot');
  }
  assert.equal((await app.readSavedSkill(owner, evaluator.id, staged.name, 'v1', 'asset.bin')).file?.isText, false);
  await assert.rejects(app.readSavedSkill(other, evaluator.id, staged.name, 'v1'), { name: 'ApplicationError' });
});

test('validates template variables in both custom evaluator prompts', () => {
  for (const field of ['systemPrompt', 'userPrompt']) {
    assert.throws(() => parseCustomEvaluator({ ...evaluator, llmConfig: { systemPrompt: '{{input}}', [field]: '{{outpt}}' } }),
      code('CUSTOM_EVALUATOR_INVALID'));
  }
});

test('publishes a frozen library Skill with v1 and keeps it after its source disappears', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'evaluator-library-'));
  const database = join(directory, 'test.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const context = { ...actor, workspaceId: 'p' };
  let sourceAvailable = true;
  const app = createCustomEvaluatorCatalogue(createCustomEvaluatorPostgresql(runner), createFilesystemArtifactStore(directory), async (_, reference) => {
    assert.equal(reference.version, 0);
    if (!sourceAvailable) throw new Error('Source removed');
    return [{ path: 'sample/SKILL.md', bytes: Buffer.from('---\nname: sample\n---\nOriginal') },
      { path: 'sample/data.bin', bytes: Buffer.from([0, 255]) }];
  });
  assert.equal(evaluator.evaluatorType, 'LLM');
  const original = { ...evaluator, llmConfig: { ...evaluator.llmConfig,
    skills: [{ kind: 'library' as const, name: 'sample', version: 0, sourceOwner: 'author' }] } };
  const saved = await app.replace(context, [original], '0');
  sourceAvailable = false;
  const v1 = await app.versions(context, evaluator.id);
  assert.equal(v1.publishedVersion, 1);
  assert.deepEqual((await app.readExecutionSkill!(context, evaluator.id, 'sample', 'v1')).find(row => row.path === 'data.bin')?.bytes, Buffer.from([0, 255]));
  const publication = await app.publish(context, evaluator.id, { evaluator: saved.evaluators[0], baseVersion: 1 }, saved.revision);
  assert.equal(publication.publishedVersion, 2);
  assert.equal(publication.selected.evaluator.evaluatorType, 'LLM');
  const savedBinding = publication.selected.evaluator.llmConfig.skills?.[0];
  assert.equal(savedBinding?.kind, 'snapshot');
  assert.deepEqual(savedBinding.source, { kind: 'library', version: 0, sourceOwner: 'author' });
  const files = await app.readExecutionSkill!(context, evaluator.id, 'sample', 'v2');
  assert.deepEqual(files?.find(row => row.path === 'data.bin')?.bytes, Buffer.from([0, 255]));
  assert.match((await app.readSavedSkill(context, evaluator.id, 'sample', 'v2', 'SKILL.md')).file!.content!, /Original/);
});

test('validates Skill package limits and keeps saved snapshots after the temporary receipt expires', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'evaluator-import-'));
  const database = join(directory, 'test.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const context = { ...actor, workspaceId: 'p' };
  const app = createCustomEvaluatorCatalogue(createCustomEvaluatorPostgresql(runner), createFilesystemArtifactStore(directory));
  const main = { path: 'sample/SKILL.md', bytes: Buffer.from('---\nname: sample\n---\nInstructions') };
  await assert.rejects(app.stageSkill(context, [main, { ...main, path: 'sample/nested/SKILL.md' }]), code('CUSTOM_EVALUATOR_SKILL_INVALID'));
  await assert.rejects(app.stageSkill(context, [{ ...main, bytes: Buffer.concat([main.bytes, Buffer.alloc(70 * 1024, 65)]) }]),
    code('CUSTOM_EVALUATOR_SKILL_INVALID'));
  const staged = await app.stageSkill(context, [
    main,
    { path: 'sample/preview.txt', bytes: Buffer.alloc(200 * 1024, 65) },
    { path: 'sample/long.txt', bytes: Buffer.alloc(530 * 1024, 65) },
  ]);
  assert.equal((await app.readStagedSkill(context, staged.importToken, 'preview.txt')).file?.content?.length, 200 * 1024);
  assert.equal((await app.readStagedSkill(context, staged.importToken, 'long.txt')).file?.truncated, true);
  const skill = { kind: 'local' as const, name: staged.name, importToken: staged.importToken };
  const definition = { ...evaluator, evaluatorType: 'LLM' as const, llmConfig: { systemPrompt: 'Review', skills: [skill, skill] } };
  await assert.rejects(app.replace(context, [definition], '0'), code('CUSTOM_EVALUATOR_SKILL_INVALID'));
  const created = await app.replace(context, [{ ...definition, llmConfig: { systemPrompt: 'Review', skills: [skill] } }], '0');
  assert.equal((await app.versions(context, definition.id)).publishedVersion, 1);
  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 48 * 60 * 60 * 1000;
    await assert.rejects(app.readStagedSkill(context, staged.importToken), code('CUSTOM_EVALUATOR_SKILL_IMPORT_EXPIRED'));
    const published = await app.publish(context, definition.id, {
      baseVersion: 1, evaluator: { ...definition, llmConfig: { systemPrompt: 'Update only the prompt' } },
    }, created.revision);
    assert.equal(published.selected.evaluator.evaluatorType, 'LLM');
    assert.deepEqual(published.selected.evaluator.llmConfig.skills, created.evaluators[0].evaluatorType === 'LLM' ? created.evaluators[0].llmConfig.skills : undefined);
    assert.equal((await app.readSavedSkill(context, definition.id, staged.name, 'v2', 'SKILL.md')).file?.content, main.bytes.toString());
    const removed = await app.publish(context, definition.id, {
      baseVersion: 2, evaluator: { ...definition, llmConfig: { systemPrompt: 'No Skill', skills: [] } },
    }, published.revision);
    assert.equal(removed.selected.evaluator.evaluatorType, 'LLM');
    assert.deepEqual(removed.selected.evaluator.llmConfig.skills, []);
  } finally { Date.now = originalNow; }
});

test('publishes a legacy v1 draft in place and keeps that release immutable on later edits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'evaluator-legacy-v1-'));
  const database = join(directory, 'test.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const context = { ...actor, workspaceId: 'p' };
  const records = createCustomEvaluatorPostgresql(runner);
  const service = createCustomEvaluatorCatalogue(records, createFilesystemArtifactStore(directory));
  const original = parseCustomEvaluator({ ...evaluator, llmConfig: { systemPrompt: 'Check the shipment' } });
  const revision = await records.compareAndSet(context, '0', [[original.id, { versions: [{ id: 'v1', version: 1, evaluator: original }] }]]);
  assert.ok(revision);
  assert.equal((await service.versions(context, original.id)).publishedVersion, undefined);
  const definition = { ...original, pointsDef: [{ label: '发货状态', note: '核对状态' }, { label: '发货日期', note: '核对日期' }] };
  const published = await service.publish(context, original.id, { evaluator: definition, baseVersion: 1 }, revision);
  assert.equal(published.publishedVersion, 1);
  assert.deepEqual(published.versions.map(ref => ref.id), ['v1']);
  assert.deepEqual(published.selected.evaluator.pointsDef, definition.pointsDef);
  const edited = await service.publish(context, original.id, { evaluator: { ...definition, pointsDef: [] }, baseVersion: 1 }, published.revision);
  assert.equal(edited.publishedVersion, 2);
  assert.deepEqual((await service.versions(context, original.id, 'v1')).selected, JSON.parse(JSON.stringify(published.selected)));
});
