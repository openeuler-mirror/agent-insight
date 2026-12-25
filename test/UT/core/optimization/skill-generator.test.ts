import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { createSkillCatalogRecords } from '../../../../packages/core/optimization/adapters/skill-catalog-records';
import { createSkillGeneratorRecords } from '../../../../packages/core/optimization/adapters/skill-generator-records';
import { createSkillGenerator } from '../../../../packages/core/optimization/application/skill-generator';

const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'generation-test' };
const markdown = '---\nname: fixture\ndescription: Analyze supplied text.\n---\n\n1. Run the script against the supplied file.\n';
const scriptPath = 'scripts/analyze.py';

async function prepare(t: TestContext, generate: (prompt: string) => string | Promise<string>) {
  const directory = await mkdtemp(join(tmpdir(), 'insight-skill-generator-'));
  const database = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve(__dirname, '../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => {
    await runner.close();
    await rm(directory, { recursive: true, force: true });
  });
  const catalog = createSkillCatalogRecords(runner, 'default');
  const generator = createSkillGenerator(createSkillGeneratorRecords(runner, 'default'), catalog,
    createFilesystemArtifactStore(directory), { generate: async (_, { prompt }) => generate(prompt) });
  const session = await generator.open(context, 'Fixture', 'open');
  return {
    generator, catalog, id: session.id,
    async run(key: string) { return (await generator.start(context, session.id, 'Generate the Skill.', key)).completion; },
  };
}

test('snapshots the reporting owner’s active Skill version without scanning historical contents', async t => {
  const { catalog } = await prepare(t, () => '');
  const snapshot = () => catalog.activeSkillVersions(context, ['fixture', 'unknown']);
  assert.deepEqual(await snapshot(), []);
  await catalog.storeSkill(context, 'fixture', { 'SKILL.md': markdown, [scriptPath]: 'v1' }, true);
  const first = await catalog.getVersion(context, 'fixture', 1, false);
  const updated = markdown + 'Changed instructions.';
  await catalog.storeSkill(context, 'fixture', { 'SKILL.md': updated, [scriptPath]: 'v2' }, false);
  assert.deepEqual(await snapshot(), [{ name: 'fixture', version: 1, digest: first.skill.digest,
    contentSha256: createHash('sha256').update(markdown).digest('hex') }]);
  assert.deepEqual(await catalog.activeSkillVersions({ ...context, principalId: 'other' }, ['fixture']), []);
  await catalog.activateVersion(context, 'fixture', 2);
  const second = await catalog.getVersion(context, 'fixture', 2, false);
  assert.deepEqual(await catalog.activeSkillVersions(context, ['fixture'], []), [{ name: 'fixture', version: 2, digest: second.skill.digest }]);
  assert.deepEqual(await snapshot(), [{ name: 'fixture', version: 2, digest: second.skill.digest,
    contentSha256: createHash('sha256').update(updated).digest('hex') }]);
});

test('generates an editable multi-file draft from a model response and copies the complete uploaded script', async t => {
  const bytes = Buffer.from('\ufeff# ' + 'a'.repeat(3000) + '\r\nprint("中文")\r\n');
  const reference = 'Actual focused evidence.\n';
  const files = { 'SKILL.md': markdown, [scriptPath]: { attachment: 'analyze.py' }, 'references/evidence.md': reference };
  let requests = 0;
  const { generator, catalog, id, run } = await prepare(t, prompt => {
    requests += 1;
    assert.match(prompt, /analyze\.py/);
    assert.ok(!prompt.includes('中文'), 'The provider prompt only contains an attachment preview');
    return '~~~json\n' + JSON.stringify({ files }) + '\n~~~';
  });
  await generator.uploadAttachments(context, id, [{ name: 'analyze.py', mime: 'text/plain', bytes }]);
  assert.deepEqual(await run('generate'), { mode: 'done', text: 'SKILL.md' });
  assert.deepEqual(await run('generate'), { mode: 'done', text: 'SKILL.md' });
  assert.equal(requests, 1);
  const saved = await generator.snapshot(context, id);
  assert.deepEqual(saved.files, { ...files, [scriptPath]: bytes.toString('utf8') });
  assert.deepEqual(await generator.downloadFile(context, id, '/workspace/' + scriptPath), bytes);
  const script = await generator.readFile(context, id, '/workspace/' + scriptPath);
  await generator.saveFile(context, id, '/workspace/' + scriptPath, script.content + '# saved\n', script.modified_at);
  const publication = await generator.publish(context, id);
  assert.deepEqual((await catalog.getVersion(context, saved.name, publication.version.version, true)).fileContents, {
    ...saved.files, [scriptPath]: bytes.toString('utf8') + '# saved\n',
  });
});

test('invalid multi-file replies preserve the prior draft and cannot publish any partial changes', async t => {
  let files: Record<string, unknown> = { 'SKILL.md': markdown, [scriptPath]: 'print("original")\n' };
  const { generator, id, run } = await prepare(t, () => JSON.stringify({ files }));
  assert.equal((await run('initial')).mode, 'done');
  const initial = await generator.snapshot(context, id);
  const invalidFiles = {
    escape: { '../outside.py': 'print(1)\n' },
    absolute: { '/outside.py': 'print(1)\n' },
    collision: { scripts: 'A regular file cannot shadow a directory.\n' },
    missingAttachment: { [scriptPath]: { attachment: 'never-uploaded.py' } },
    invalidContent: { [scriptPath]: 'print(1)\0\n' },
    oversized: { [scriptPath]: 'a'.repeat(256 * 1024 + 1) },
    tooMany: Object.fromEntries(Array.from({ length: 128 }, (_, index) => ['references/' + index + '.md', 'text'])),
    oversizedWorkspace: Object.fromEntries(Array.from({ length: 5 }, (_, index) =>
      ['references/' + index + '.md', 'a'.repeat(220 * 1024)])),
  };
  for (const [key, additions] of Object.entries(invalidFiles)) {
    files = { 'SKILL.md': '# A changed Skill\n', ...additions };
    await assert.rejects(run(key), error => error instanceof ApplicationError &&
      error.definition.code === 'OPTIMIZATION_GENERATION_INVALID_DRAFT', key);
    assert.deepEqual(await generator.snapshot(context, id), initial, key);
  }
});

test('an older Markdown-only provider can revise SKILL.md without removing supplemental files', async t => {
  const initial = { 'SKILL.md': markdown, [scriptPath]: 'print("initial")\n' };
  let output = JSON.stringify({ files: initial });
  const { generator, id, run } = await prepare(t, () => output);
  assert.equal((await run('initial')).mode, 'done');
  output = '~~~markdown\n# Revised\n2. Read the file.\n~~~';
  assert.equal((await run('markdown')).mode, 'done');
  assert.deepEqual((await generator.snapshot(context, id)).files, { ...initial, 'SKILL.md': '# Revised\n2. Read the file.\n' });
});

test('a cancelled generation does not write any files from a late model reply', async t => {
  const received = Promise.withResolvers<void>();
  const response = Promise.withResolvers<string>();
  const { generator, id, run } = await prepare(t, () => {
    received.resolve();
    return response.promise;
  });
  const completion = run('cancelled');
  await received.promise;
  assert.equal((await generator.stop(context, id)).cancelled, true);
  response.resolve(JSON.stringify({ files: { 'SKILL.md': markdown, [scriptPath]: 'print("late")\n' } }));
  assert.equal((await completion).mode, 'cancelled');
  assert.deepEqual((await generator.read(context, id)).files, []);
});
