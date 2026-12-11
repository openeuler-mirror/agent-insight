import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../../../../scripts/prepare-deployment-env.sh', import.meta.url));
const keyName = 'PLATFORM_SETTINGS_ENCRYPTION_KEY';
const env = { ...process.env };
delete env[keyName];

function prepare(path, mode, overrides = {}) {
  return exec('bash', [script, path, mode], { env: { ...env, ...overrides }, timeout: 10_000 });
}

function keyFrom(contents) {
  const values = [...contents.matchAll(new RegExp('^' + keyName + '=([^\\n]+)$', 'gm'))];
  assert.equal(values.length, 1, 'the configuration contains exactly one generated encryption key');
  const key = values[0][1];
  const raw = Buffer.from(key, 'base64');
  assert.equal(raw.length, 32);
  assert.equal(raw.toString('base64'), key);
  return key;
}

test('source and image deployments provision independent encryption keys and reuse them on restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-deployment-env-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keys = [];
  for (const mode of ['source', 'image']) {
    const path = join(directory, mode + '.env');
    await prepare(path, mode);
    const first = await readFile(path, 'utf8');
    keys.push(keyFrom(first));
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    await prepare(path, mode);
    assert.equal(await readFile(path, 'utf8'), first);
  }
  assert.notEqual(keys[0], keys[1]);

  const template = join(directory, 'prefilled.env.example');
  const path = join(directory, 'shared-model-credential.env');
  const sharedKey = Buffer.alloc(32, 46).toString('base64');
  await writeFile(template, keyName + '=' + sharedKey + '\n');
  await exec('bash', [script, path, 'image', template], { env, timeout: 10_000 });
  assert.equal(keyFrom(await readFile(path, 'utf8')), sharedKey);
});

test('upgrades fill an omitted or empty key without rotating existing credentials or discarding settings', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-deployment-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const old = 'OBS_TOKEN=unchanged-test-token\n# Hand-edited configuration\nWEB_PORT=4311\n';
  const source = join(directory, 'existing.env');
  const link = join(directory, 'selected.env');
  await writeFile(source, old, { mode: 0o640 });
  await symlink('existing.env', link);
  await Promise.all(Array.from({ length: 4 }, () => prepare(link, 'source')));
  const filled = await readFile(source, 'utf8');
  assert.ok(filled.startsWith(old));
  keyFrom(filled);
  assert.equal((await stat(source)).mode & 0o777, 0o640);
  await prepare(link, 'image');
  assert.equal(await readFile(source, 'utf8'), filled);

  const blank = join(directory, 'blank.env');
  await writeFile(blank, old + keyName + '="" # auto-generated on upgrade\n', { mode: 0o600 });
  const upstreamKey = Buffer.alloc(32, 88).toString('base64');
  await prepare(blank, 'image', { [keyName]: upstreamKey });
  assert.equal(keyFrom(await readFile(blank, 'utf8')), upstreamKey);
  const configured = old + keyName + '="' + upstreamKey + '" # keep this value\n';
  await writeFile(blank, configured);
  await prepare(blank, 'source', { [keyName]: Buffer.alloc(32, 99).toString('base64') });
  assert.equal(await readFile(blank, 'utf8'), configured);
});
