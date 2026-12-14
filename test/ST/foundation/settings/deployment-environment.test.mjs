import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../../../../scripts/prepare-deployment-env.sh', import.meta.url));
const buildImages = fileURLToPath(new URL('../../../../scripts/build-images.sh', import.meta.url));
const keyName = 'PLATFORM_SETTINGS_ENCRYPTION_KEY';
const env = { ...process.env };
delete env[keyName];

function prepare(path, mode, overrides = {}) {
  return exec('bash', [script, path, mode], { env: { ...env, ...overrides }, timeout: 10_000 });
}

test('image builds pair Web and API by architecture and only export verified pairs', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'insight-build-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const calls = join(cwd, 'calls');
  await writeFile(join(cwd, 'docker'), `#!/bin/sh
echo "$*" >> "$CALLS"
case "$*" in
  "buildx build "*) exit 0 ;;
  "image inspect "*amd64) echo "linux/amd64 1048576 ubi9/nodejs-22-minimal 1000:0" ;;
  "image inspect "*arm64) echo "$ARM_PLATFORM 1048576 $RUNTIME" ;;
  "save "*) echo "$*" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const build = (args, platform = 'linux/arm64', runtime = 'ubi9/nodejs-22-minimal 1000:0') => exec('bash', [buildImages, ...args], {
    cwd, env: { ...env, PATH: cwd + ':' + env.PATH, CALLS: calls, ARM_PLATFORM: platform, RUNTIME: runtime },
  });
  const exportArgs = ['--version', 'v1', '--output', 'images'];
  await assert.rejects(build(['other']), /amd64/);
  await assert.rejects(build(['arm64', '--version', '../bad']), /Invalid image version/);
  const { stdout } = await build(['amd64']);
  assert.match(stdout, /AGENT_INSIGHT_API_IMAGE=agent-insight-api:([a-f0-9]{12,}(?:-dirty)?|local)-amd64 AGENT_INSIGHT_WEB_IMAGE=agent-insight-web:\1-amd64/);
  const output = stdout.match(/Exported images and MD5SUMS to (dist\/images-[^\n]+)/)[1];
  const defaultSums = await readFile(join(cwd, output, 'MD5SUMS'), 'utf8');
  assert.match(defaultSums, /-amd64\.tar\.gz\n$/);
  assert.match(gunzipSync(await readFile(join(cwd, output, defaultSums.trim().split('  ')[1]))).toString(), /agent-insight-api:/);
  await writeFile(calls, '');
  await build(['amd64', '--load-only']);
  assert.doesNotMatch(await readFile(calls, 'utf8'), /arm64|^save /m);
  await assert.rejects(build(['amd64', '--load-only', ...exportArgs]), /Usage/);
  await assert.rejects(build(['arm64', ...exportArgs], 'linux/amd64'), /linux\/arm64/);
  await assert.rejects(build(['arm64', ...exportArgs], 'linux/arm64', 'debian 1000:0'), /Expected UBI9/);
  await assert.rejects(build(['arm64', ...exportArgs], 'linux/arm64', 'ubi9/nodejs-22-minimal 0'), /Expected UBI9/);
  await assert.rejects(stat(join(cwd, 'images')), { code: 'ENOENT' });
  await writeFile(calls, '');
  await build(['all', ...exportArgs]);
  const commands = (await readFile(calls, 'utf8')).trim().split('\n');
  const checksums = await readFile(join(cwd, 'images', 'MD5SUMS'), 'utf8');
  for (const arch of ['amd64', 'arm64']) {
    for (const target of ['api', 'web']) {
      const tag = `agent-insight-${target}:v1-${arch}`;
      assert.equal(commands.filter(line => line.startsWith('buildx build ') && line.includes('--platform linux/' + arch)
        && line.includes('--target ' + target) && line.includes(tag) && line.includes('--load')).length, 1);
    }
    const file = `agent-insight-v1-${arch}.tar.gz`;
    const saved = await readFile(join(cwd, 'images', file));
    const digest = createHash('md5').update(saved).digest('hex');
    assert.ok(checksums.includes(digest + '  ' + file));
    const contents = gunzipSync(saved).toString();
    assert.ok(contents.includes('agent-insight-api:v1-' + arch) && contents.includes('agent-insight-web:v1-' + arch));
  }
  await assert.rejects(build(['amd64', ...exportArgs]), /already exists/);
  assert.equal(await readFile(join(cwd, 'images', 'MD5SUMS'), 'utf8'), checksums);
});

test('OpenShift selects matching API and Web images and preserves the deployment secret', async t => {
  const start = fileURLToPath(new URL('../../../../scripts/start-openshift.sh', import.meta.url));
  const cwd = await mkdtemp(join(tmpdir(), 'insight-oc-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const calls = join(cwd, 'calls');
  await writeFile(join(cwd, 'oc'), `#!/bin/sh
set -eu
[ "$1" = "-n" ] && [ "$2" = "qa" ] || exit 1
shift 2
echo "$*" >> "$CALLS"
case "$1 $2" in
  "get secret") echo "$EXISTING" ;;
  "get pvc") echo "pvc/agent-insight-ocp" ;;
  "get route") echo "test.example.org" ;;
  "apply -f") grep -q 'kind: Route' "$3" ;;
  "apply -k") cat "$3/kustomization.yaml" >> "$CALLS" ;;
  "rollout status") exit 0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const deploy = (api, web, secret = 'secret/agent-insight-ocp-secret') => exec('bash', [start, 'qa'], {
    cwd, env: {
      ...env, PATH: cwd + ':' + env.PATH, CALLS: calls, EXISTING: secret,
      AGENT_INSIGHT_API_IMAGE: 'registry.example.org:5000/team/api:' + api,
      AGENT_INSIGHT_WEB_IMAGE: 'registry.example.org:5000/team/web:' + web,
      CLICKHOUSE_IMAGE: 'clickhouse/clickhouse-server:26.8',
    },
  });
  await assert.rejects(deploy('v1-amd64', 'v1-arm64'), /Conflicting image architectures/);
  await assert.rejects(stat(calls), { code: 'ENOENT' });
  await assert.rejects(deploy('v1', 'v1', ''), /Restore the original Secret/);
  for (const tag of ['v1-amd64', 'v1-arm64', 'v1']) {
    await writeFile(calls, '');
    await deploy(tag, tag);
    const commands = await readFile(calls, 'utf8');
    for (const target of ['api', 'web']) {
      assert.ok(commands.includes(`newName: 'registry.example.org:5000/team/${target}'\n    newTag: '${tag}'`));
    }
    assert.ok(commands.includes('value: https://test.example.org'));
    assert.doesNotMatch(commands, /create secret/);
    if (tag === 'v1') assert.doesNotMatch(commands, /nodeSelector/);
    else assert.ok(commands.includes('kubernetes.io~1arch\n        value: ' + tag.slice(3)));
    assert.match(commands, /rollout status deployment\/agent-insight-clickhouse[\s\S]*rollout status deployment\/agent-insight-ocp/);
  }
});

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
  const updated = old.replace('OBS_TOKEN', 'PLATFORM_BOOTSTRAP_TOKEN');
  const source = join(directory, 'existing.env');
  const link = join(directory, 'selected.env');
  await writeFile(source, old);
  await chmod(source, 0o640);
  await symlink('existing.env', link);
  await Promise.all(Array.from({ length: 4 }, () => prepare(link, 'source')));
  const filled = await readFile(source, 'utf8');
  assert.ok(filled.startsWith(updated));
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
  assert.equal(await readFile(blank, 'utf8'), configured.replace(old, updated));

  for (const [adapter, name] of [['postgresql', 'POSTGRESQL_URL'], ['opengauss', 'OPENGAUSS_URL'], ['mariadb', 'MARIADB_URL']]) {
    const input = configured + [
      'export OBS_HOST = "127.0.0.1"', 'OBS_PORT=5000', 'API_PORT=6000',
      'WEB_BIND_HOST=0.0.0.0', 'PLATFORM_LOCAL_ACCOUNT_ORIGIN=http://192.0.2.7:4311',
      'OBS_TRANSACTIONAL_ADAPTER=' + adapter, name + '=', 'OBS_DATABASE_URL="connection#1" # test',
      'OBS_CLICKHOUSE_PASSWORD="value#OBS_TOKEN"', 'CLICKHOUSE_PASSWORD=', 'CUSTOM=OBS_TOKEN', '',
    ].join('\n');
    await writeFile(blank, input);
    await prepare(blank, 'image');
    const result = await readFile(blank, 'utf8');
    assert.ok(result.includes('export API_HOST = "127.0.0.1"'));
    assert.ok(result.includes('WEB_HOST=0.0.0.0\nPLATFORM_PUBLIC_URL=http://192.0.2.7:4311'));
    assert.ok(result.includes('STORAGE_TRANSACTIONAL_ADAPTER=' + adapter));
    assert.ok(result.includes(name + '="connection#1" # test'));
    assert.ok(result.includes('CLICKHOUSE_PASSWORD="value#OBS_TOKEN"\nCUSTOM=OBS_TOKEN'));
    assert.deepEqual(result.match(/^API_PORT=.*$/gm), ['API_PORT=6000']);
    assert.doesNotMatch(result, /^(export )?(OBS_|WEB_BIND_HOST|PLATFORM_LOCAL_ACCOUNT_ORIGIN)/m);
    await prepare(blank, 'source');
    assert.equal(await readFile(blank, 'utf8'), result);
  }
});
