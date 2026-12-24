import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { promisify } from 'node:util';
import { parse } from 'yaml';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../../../../scripts/prepare-deployment-env.sh', import.meta.url));
const buildImages = fileURLToPath(new URL('../../../../scripts/build-images.sh', import.meta.url));
const runtimeVersion = Object.keys(JSON.parse(await readFile(join(script, '../../extensions/evaluation/benchmarks/harbor/verifier-runtime.json'), 'utf8'))).at(-1);
const keyName = 'PLATFORM_SETTINGS_ENCRYPTION_KEY';
const env = { ...process.env };
delete env[keyName];
delete env.EVALUATION_BENCHMARK_SIGNING_KEY;
delete env.EVALUATION_HARBOR_STORE;
delete env.EVALUATION_HARBOR_IMPORTS;

function prepare(path, mode, overrides = {}) {
  return exec('bash', [script, path, mode], { env: { ...env, ...overrides }, timeout: 10_000 });
}

test('image builds export matching Web, API and Harbor verifier images per architecture', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'insight-build-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const calls = join(cwd, 'calls');
  await writeFile(join(cwd, 'docker'), `#!/bin/sh
echo "$*" >> "$CALLS"
case "$*" in
  "buildx build "*) exit 0 ;;
  "image inspect "*amd64) echo "linux/amd64 1048576" ;;
  "image inspect "*arm64) echo "$ARM_PLATFORM 1048576" ;;
  "save "*) echo "$*" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const build = (args, platform = 'linux/arm64') => exec('bash', [buildImages, ...args], {
    cwd, env: { ...env, PATH: cwd + ':' + env.PATH, CALLS: calls, ARM_PLATFORM: platform },
  });
  const exportArgs = ['--version', 'v1', '--output', 'images'];
  await assert.rejects(build(['other']), /amd64/);
  await assert.rejects(build(['arm64', '--version', '../bad']), /Invalid image version/);
  const { stdout } = await build(['amd64']);
  assert.match(stdout, /AGENT_INSIGHT_API_IMAGE=agent-insight-api:([a-f0-9]{12,}(?:-dirty)?|local)-amd64 AGENT_INSIGHT_WEB_IMAGE=agent-insight-web:\1-amd64 EVALUATION_HARBOR_VERIFIER_IMAGE=agent-insight-verifier:v\d+\.\d+\.\d+-amd64/);
  const output = stdout.match(/Exported images and MD5SUMS to (dist\/images-[^\n]+)/)[1];
  const defaultSums = await readFile(join(cwd, output, 'MD5SUMS'), 'utf8');
  assert.match(defaultSums, /-amd64\.tar\.gz\n$/);
  assert.match(gunzipSync(await readFile(join(cwd, output, defaultSums.trim().split('  ')[1]))).toString(), /agent-insight-api:/);
  await writeFile(calls, '');
  await build(['amd64', '--load-only']);
  assert.doesNotMatch(await readFile(calls, 'utf8'), /arm64|^save /m);
  await assert.rejects(build(['amd64', '--load-only', ...exportArgs]), /Usage/);
  await assert.rejects(build(['arm64', ...exportArgs], 'linux/amd64'), /linux\/arm64/);
  await assert.rejects(stat(join(cwd, 'images')), { code: 'ENOENT' });
  await writeFile(calls, '');
  await build(['all', ...exportArgs]);
  const commands = (await readFile(calls, 'utf8')).trim().split('\n');
  const checksums = await readFile(join(cwd, 'images', 'MD5SUMS'), 'utf8');
  for (const arch of ['amd64', 'arm64']) {
    for (const target of ['api', 'web', 'verifier']) {
      const stage = target === 'verifier' ? 'harbor-verifier' : target;
      const tag = `agent-insight-${target}:${target === 'verifier' ? runtimeVersion : 'v1'}-${arch}`;
      assert.equal(commands.filter(line => line.startsWith('buildx build ') && line.includes('--platform linux/' + arch)
        && line.includes('--target ' + stage) && line.includes(tag) && line.includes('--load')).length, 1);
    }
    const file = `agent-insight-v1-${arch}.tar.gz`;
    const saved = await readFile(join(cwd, 'images', file));
    const digest = createHash('md5').update(saved).digest('hex');
    assert.ok(checksums.includes(digest + '  ' + file));
    const contents = gunzipSync(saved).toString();
    assert.equal(contents.trim(), `save agent-insight-api:v1-${arch} agent-insight-web:v1-${arch} agent-insight-verifier:${runtimeVersion}-${arch}`);
  }
  await assert.rejects(build(['amd64', ...exportArgs]), /already exists/);
  assert.equal(await readFile(join(cwd, 'images', 'MD5SUMS'), 'utf8'), checksums);
});

test('offline packaging validates database and verifier selections and generates local credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-offline-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prepareDeps = join(script, '../../tools/prepare_offline_deps.py');
  const { stdout: help } = await exec('python3', ['-I', '-B', prepareDeps, '--help'], { cwd: directory });
  assert.match(help, /--extra/);
  const packaging = join(script, '..', 'package-offline.sh');
  const workflow = await readFile(join(script, '../../.atomgit/workflows/package-offline.yml'), 'utf8');
  const build = await readFile(packaging, 'utf8');
  assert.ok(build.includes("printf '[]\\n' > root-api/app/offline-datasets.json"));
  for (const path of ['deploy/images/Dockerfile', '.dockerignore']) {
    const contents = await readFile(join(script, '../..', path));
    const digest = createHash('sha256').update(contents).digest('hex');
    assert.ok(build.includes(digest + '  source/' + path), 'Review offline build inputs for ' + path);
  }
  assert.match(build, /prepare-verifier-docker\.sh" "\$pack\//);
  const dockerfile = await readFile(join(script, '../../deploy/images/Dockerfile'), 'utf8');
  const runtime = dockerfile.split(' AS harbor-verifier\n')[1].split('\nFROM ')[0];
  assert.match(runtime, /\/usr\/local\/bin\/opencode/);
  assert.doesNotMatch(runtime, /verifier\.mjs|skill_guard\.py|extensions\//);
  assert.match(dockerfile.split(' AS api\n')[1], /--from=verifier-build \/app\/verifier\.mjs/);
  assert.match(build, /--outfile=\.\.\/root-api\/app\/verifier\.mjs/);
  assert.doesNotMatch(build, /root-verifier\/app\/(?:verifier\.mjs|skill_guard\.py)/);
  const { on, jobs, concurrency, env: parameters } = parse(workflow);
  assert.deepEqual(Object.keys(on), ['workflow_dispatch']);
  assert.equal(concurrency.max, 1);
  assert.equal(concurrency['exceed-action'], 'QUEUE');
  assert.doesNotMatch(workflow, /gyctl|ComputingActionTest/);
  const { inputs } = on.workflow_dispatch;
  assert.deepEqual(inputs.architecture.options, ['amd64', 'arm64']);
  assert.deepEqual(Object.keys(jobs), inputs.architecture.options);
  assert.equal(inputs.verifier.type, 'boolean');
  assert.equal(parameters.WITH_VERIFIER, '${{ inputs.verifier }}');
  for (const [arch, job] of Object.entries(jobs)) {
    assert.equal(job.steps.find(step => step.uses === 'checkout').with.ref, 'master');
    const packageStep = job.steps.find(step => step.run?.includes('package-offline.sh ' + arch + ' out'));
    assert.ok(packageStep);
    const upload = job.steps.find(step => step.uses === 'upload-artifact');
    assert.equal(upload.with['retention-days'], 7);
    assert.ok(upload.with.name.endsWith(arch));
    assert.match(upload.if, /inputs.plan_only/);
  }
  const options = ['postgresql', 'mariadb', 'opengauss', 'clickhouse', 'verifier'];
  assert.deepEqual(options.map(name => inputs[name].default), [true, false, false, true, true]);
  const clean = { ...env };
  for (const name of options) delete clean['WITH_' + name.toUpperCase()];
  const plan = (arch, selections = {}) => exec('bash', [packaging, arch, '--plan'], {
    cwd: directory, env: { ...clean, ...selections },
  });
  assert.match((await plan('amd64')).stdout, /transaction=postgresql .*analytics=clickhouse .*images=5/);
  await assert.rejects(plan('invalid'));
  await assert.rejects(plan('amd64', { WITH_VERIFIER: 'yes' }), /Invalid checkbox for verifier/);
  await assert.rejects(plan('amd64', { WITH_POSTGRESQL: 'yes' }), /Invalid checkbox/);
  for (const arch of ['amd64', 'arm64']) {
    for (let mask = 0; mask < 2 ** options.length; mask++) {
      const selected = options.filter((_, i) => mask & (1 << i));
      const selections = Object.fromEntries(options.map(name => ['WITH_' + name.toUpperCase(), String(selected.includes(name))]));
      const transactional = selected.filter(name => name !== 'clickhouse' && name !== 'verifier');
      if (transactional.length > 1) {
        await assert.rejects(plan(arch, selections), /最多勾选一种/);
        continue;
      }
      const tx = transactional[0] ?? 'sqlite';
      const ck = selected.includes('clickhouse') ? 'clickhouse' : 'external';
      const platform = selected.includes('verifier') ? 'api,web,verifier' : 'api,web';
      assert.equal((await plan(arch, selections)).stdout.trim(),
        `linux/${arch} | transaction=${tx} | analytics=${ck} | platform=${platform} | images=${selected.length + 2}`);
    }
  }
  // Exercise the real Docker archive writer with miniature dependency layers on both architectures.
  const root = join(script, '../..');
  const digest = data => createHash('sha256').update(data).digest('hex');
  const revision = 'abc012345678'.padEnd(40, '0');
  for (const arch of inputs.architecture.options) {
    const cwd = join(directory, arch);
    await mkdir(join(cwd, 'deps'), { recursive: true });
    await symlink(root, join(cwd, 'source'), 'dir');
    const runtime = Array.from({ length: 7 }, (_, i) => digest(String(i)));
    for (const [index, id] of runtime.entries()) await writeFile(join(cwd, 'deps', id), String(index));
    const ubi = JSON.stringify({ architecture: arch, os: 'linux', config: { Env: [], Labels: {}, Cmd: ['/bin/bash'] },
      rootfs: { diff_ids: runtime.slice(0, 2).map(id => 'sha256:' + id) } });
    await writeFile(join(cwd, 'ubi.json'), ubi);
    await writeFile(join(cwd, 'deps.json'), JSON.stringify({ arch, runtime, ubi: digest(ubi) }));
    for (const target of ['api', 'web', 'cache', 'verifier']) await writeFile(join(cwd, target + '.tar'), target);
    await exec('python3', ['-I', '-B', join(root, 'deploy/images/offline_images.py'), 'assemble', arch, 'sqlite', 'external', revision], { cwd });
    const entries = JSON.parse((await exec('tar', ['-xOf', 'images.tar', 'manifest.json'], { cwd })).stdout);
    assert.equal(entries.length, 3);
    const tag = 'agent-insight-verifier:' + runtimeVersion + '-ubi9-' + arch;
    const verifier = entries.find(item => item.RepoTags.includes(tag));
    const config = (await exec('tar', ['-xOf', 'images.tar', verifier.Config], { cwd })).stdout;
    const image = JSON.parse(config);
    assert.equal(image.architecture, arch);
    assert.equal(image.config.User, '1000:1000');
    assert.deepEqual(image.config.Entrypoint, ['node']);
    assert.equal(image.config.Cmd, undefined);
    assert.deepEqual(image.rootfs.diff_ids, [...runtime.slice(0, 6), digest('verifier')].map(id => 'sha256:' + id));
    const lines = (await readFile(join(cwd, 'images.list'), 'utf8')).trim().split('\n');
    const line = lines.find(row => row.split(' ')[1] === tag);
    assert.equal(line.split(' ')[0], 'sha256:' + digest(config));
    assert.match(line.split(' ')[2], /^sha256:[a-f0-9]{64}$/);

    // Disabled builds have no verifier.tar to read and must not reuse the prior manifest.
    for (const target of ['api', 'web', 'cache']) await writeFile(join(cwd, target + '.tar'), target);
    await exec('python3', ['-I', '-B', join(root, 'deploy/images/offline_images.py'), 'assemble', arch,
      'sqlite', 'external', revision, '--verifier', 'false'], { cwd });
    const minimal = JSON.parse((await exec('tar', ['-xOf', 'images.tar', 'manifest.json'], { cwd })).stdout);
    const expected = [`agent-insight-api:${revision.slice(0, 12)}-no-verifier-${arch}`, `agent-insight-web:${revision.slice(0, 12)}-${arch}`];
    assert.deepEqual(minimal.flatMap(entry => entry.RepoTags), expected);
    const list = await readFile(join(cwd, 'images.list'), 'utf8');
    assert.deepEqual(list.trim().split('\n').map(row => row.split(' ')[1]), expected);
    const files = (await exec('tar', ['-tf', 'images.tar'], { cwd })).stdout;
    assert.ok(!files.includes(digest('verifier')));
  }
  for (const tx of options.slice(0, 3)) {
    const template = join(directory, tx + '.template');
    const output = join(directory, tx + '.env');
    const admin = tx === 'postgresql' ? 'POSTGRES_ADMIN_PASSWORD' : 'DB_ADMIN_PASSWORD';
    await writeFile(template, [
      'STORAGE_TRANSACTIONAL_ADAPTER=' + tx, tx.toUpperCase() + '_URL=', admin + '=',
      ...(tx === 'postgresql' ? [] : ['DB_APP_PASSWORD=']), '',
    ].join('\n'));
    const init = () => exec('bash', [script, output, 'image', template], { env });
    const { stdout } = await init();
    const first = await readFile(output, 'utf8');
    assert.ok(!stdout.includes(signingKeyFrom(first)));
    const values = Object.fromEntries(first.trim().split('\n').map(line => line.split(/=(.*)/)));
    const url = new URL(values[tx.toUpperCase() + '_URL']);
    assert.equal(url.hostname, tx);
    assert.ok(url.password && values[admin] && values[admin] !== url.password);
    if (tx !== 'postgresql') assert.equal(url.password, values.DB_APP_PASSWORD);
    assert.ok(!stdout.includes(url.password) && !stdout.includes(values[admin]));
    await init();
    assert.equal(await readFile(output, 'utf8'), first);
  }
});

test('Compose and offline grading use the deployment daemon and grant socket access only to API', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'insight-verifier-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const calls = join(cwd, 'calls');
  const settings = [
    'STORAGE_TRANSACTIONAL_ADAPTER=sqlite', 'WEB_PORT=4311', 'WEB_HOST=127.0.0.1',
    'API_PUBLISH_HOST=127.0.0.1', 'DB_PUBLISH_HOST=127.0.0.1', 'CLICKHOUSE_URL=http://external:8123',
    'CLICKHOUSE_DATABASE=default', 'PLATFORM_LOCAL_ACCOUNT_PASSWORD=test', 'PLATFORM_BOOTSTRAP_TOKEN=test',
    'PLATFORM_SETTINGS_ENCRYPTION_KEY=test', 'AGENT_INSIGHT_API_IMAGE=agent-insight-api:test',
    'EVALUATION_HARBOR_VERIFIER_IMAGE=agent-insight-verifier:test',
  ].join('\n') + '\n';
  await writeFile(join(cwd, '.env'), settings);
  await writeFile(join(cwd, 'env.template'), settings);
  await writeFile(join(cwd, 'architecture'), 'arm64\n');
  await writeFile(join(cwd, 'uname'), '#!/bin/sh\necho aarch64\n', { mode: 0o755 });
  await writeFile(join(cwd, 'images.list'), ['api', 'web', 'verifier']
    .map(name => `sha256:123 agent-insight-${name}:test sha256:456\n`).join(''));
  for (const file of ['deploy-offline.sh', 'prepare-verifier-docker.sh', 'prepare-deployment-env.sh']) {
    await writeFile(join(cwd, file), await readFile(join(script, '..', file)));
  }
  await writeFile(join(cwd, 'docker'), `#!/bin/sh
echo "$*" >> "$CALLS"
case "$*" in
  'version --format '*|'run '*"node:sqlite"*) ;;
  'compose version'|compose*' ps') ;;
  compose*' config --environment') cat .env ;;
  compose*'harbor-verifier.yaml up -d --wait') echo "$INSIGHT_DEPLOY_DOCKER_SOCKET $INSIGHT_DEPLOY_DOCKER_GID" ;;
  'context inspect '*) echo unix:///run/deploy/docker.sock ;;
  'info --format {{.OperatingSystem}}') echo Linux ;;
  'info --format {{.ID}}') echo deployment ;;
  'image inspect -f '*agent-insight-verifier:test) test "$FAIL" != missing && echo "linux/arm64 sha256:123" ;;
  'image inspect -f '*) echo "linux/arm64 sha256:123" ;;
  'image inspect agent-insight-verifier:test') test "$FAIL" != missing ;;
  'image inspect agent-insight-api:test') ;;
  'run '*'--entrypoint node agent-insight-api:test --import tsx '*'.checkVerifier('*) test "$FAIL" != seccomp ;;
  'run '*'--entrypoint node agent-insight-api:test '*) echo 991 ;;
  'run '*'--group-add 991 --entrypoint docker agent-insight-api:test info '*)
    if [ "$FAIL" = denied ]; then exit 1; fi
    if [ "$FAIL" = mismatch ]; then echo different; else echo deployment; fi ;;
  'container inspect '*|'network inspect '*|'volume inspect '*) exit 1 ;;
  'inspect -f '*) echo 'running healthy' ;;
  'network create '*|'volume create '*|'port '*|'run -d '*|'run '*'/bin/true '*|'run '*'migrate-observation.ts') ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  const run = (entry, overrides = {}) => exec('bash', entry, { cwd, timeout: 10000,
    env: { PATH: cwd + ':' + env.PATH, CALLS: calls, ...overrides } });
  const compose = [join(script, '..', 'start-image.sh'), cwd];
  const offline = ['deploy-offline.sh', 'start'];
  await mkdir(join(cwd, 'config'));
  await writeFile(join(cwd, 'config/benchmark-datasets.yaml'), '[]\n');
  assert.match((await run(compose)).stdout, /\/run\/deploy\/docker.sock 991/);
  assert.match(await readFile(calls, 'utf8'), /benchmark-datasets\.yaml/);
  signingKeyFrom(await readFile(join(cwd, '.env'), 'utf8'));
  const platform = parse(await readFile(join(script, '../../deploy/compose/platform.yaml'), 'utf8'));
  assert.equal(platform['x-platform-api'].environment.EVALUATION_HARBOR_STORE, '${EVALUATION_HARBOR_STORE:-/data/harbor}');
  const overlay = parse(await readFile(join(script, '../../deploy/compose/harbor-verifier.yaml'), 'utf8'));
  assert.deepEqual(Object.keys(overlay.services), ['api']);
  const { api } = overlay.services;
  assert.match(api.group_add[0], /INSIGHT_DEPLOY_DOCKER_GID/);
  assert.match(api.volumes[0].source, /INSIGHT_DEPLOY_DOCKER_SOCKET/);
  assert.equal(api.volumes[0].bind.create_host_path, false);
  assert.equal(api.volumes[0].read_only, true);
  assert.equal(api.environment.DOCKER_HOST, 'unix://' + api.volumes[0].target);
  await writeFile(join(cwd, '.env'), settings);
  await run(offline);
  const upgraded = await readFile(join(cwd, '.env'), 'utf8');
  signingKeyFrom(upgraded);
  assert.ok(upgraded.startsWith(settings));
  await run(['deploy-offline.sh', 'check']);
  const commands = await readFile(calls, 'utf8');
  assert.equal(commands.split('.checkVerifier(').length - 1, 1);
  assert.doesNotMatch(commands, /--host |image (save|load)|rootless|--privileged/);
  const started = commands.split('\n').filter(line => line.startsWith('run -d ') || line.includes('migrate-observation.ts'));
  assert.equal(started.length, 3);
  const mounted = started.filter(line => line.includes('docker.sock'));
  assert.equal(mounted.length, 1);
  assert.match(mounted[0], /--name agent-insight-offline-api .*src=\/run\/deploy\/docker.sock,dst=\/run\/insight-verifier\/docker.sock,readonly .*--group-add 991/);
  assert.match(mounted[0], /EVALUATION_HARBOR_VERIFIER_IMAGE=agent-insight-verifier:test/);
  assert.match(mounted[0], /EVALUATION_HARBOR_VERIFIER_PULL_POLICY=never/);
  assert.match(mounted[0], /EVALUATION_HARBOR_STORE=\/data\/harbor /);
  assert.match(mounted[0], /EVALUATION_HARBOR_IMPORTS=\/app\/offline-datasets\.json /);
  await assert.rejects(run(['deploy-offline.sh', 'check'], { FAIL: 'seccomp' }), /self-test failed/);
  await assert.rejects(run(['deploy-offline.sh', 'check'], { FAIL: 'missing' }), /不匹配/);
  for (const entry of [compose, offline]) {
    await writeFile(calls, '');
    await run(entry, { FAIL: 'missing' });
    await run(entry, { FAIL: 'seccomp' });
    assert.doesNotMatch(await readFile(calls, 'utf8'), /checkVerifier|^pull /m);
    await writeFile(calls, '');
    await assert.rejects(run(entry, { DOCKER_HOST: 'tcp://example.invalid' }), /local Docker Unix socket/);
    await assert.rejects(run(entry, { FAIL: 'denied' }), /cannot access/);
    await assert.rejects(run(entry, { FAIL: 'mismatch' }), /same Docker daemon/);
    assert.doesNotMatch(await readFile(calls, 'utf8'), / up -d |run -d |migrate-observation/);
  }

  await writeFile(calls, '');
  await writeFile(join(cwd, 'images.list'), ['api', 'web']
    .map(name => `sha256:123 agent-insight-${name}:test sha256:456\n`).join(''));
  await writeFile(join(cwd, 'uname'), '#!/bin/sh\necho aarch64\n', { mode: 0o755 });
  const custom = upgraded + 'EVALUATION_HARBOR_STORE=/data/custom\nEVALUATION_HARBOR_IMPORTS=/data/list.json\n';
  await writeFile(join(cwd, '.env'), custom);
  await run(['deploy-offline.sh', 'check']);
  const { stdout } = await run(offline, { FAIL: 'denied' });
  assert.equal(await readFile(join(cwd, '.env'), 'utf8'), custom);
  assert.match(stdout, /未包含 Harbor 评测沙箱/);
  const minimal = await readFile(calls, 'utf8');
  assert.match(minimal, /node:sqlite/);
  assert.match(minimal, /--name agent-insight-offline-api /);
  assert.match(minimal, /--name agent-insight-offline-web /);
  assert.doesNotMatch(minimal, /-e EVALUATION_HARBOR_(STORE|IMPORTS)=/);
  assert.doesNotMatch(minimal, /docker\.sock|group-add|DOCKER_HOST|agent-insight-verifier|skill_guard|context inspect|info --format/);
});

function signingKeyFrom(contents) {
  const lines = contents.match(/^EVALUATION_BENCHMARK_SIGNING_KEY=.*$/gm);
  assert.equal(lines?.length, 1);
  const key = lines[0].split('=')[1];
  assert.match(key, /^[0-9a-f]{64}$/);
  return key;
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

test('source startup provisions server Harbor before npm and reuses the verified Python and CLI', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight source '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = join(directory, 'bin');
  await mkdir(bin);
  const executable = (name, text) => writeFile(join(bin, name), '#!/bin/sh\nset -eu\n' + text, { mode: 0o700 });
  // Stop at the next deployment step without running npm ci in the developer's checkout.
  await executable('npm', 'printf "%s\\n" "$EVALUATION_HARBOR_PYTHON" "$EVALUATION_HARBOR_CLI" "$EVALUATION_HARBOR_STORE" > "$CHECK_PATHS"\nexit 73');
  await executable('harbor', 'exit 1');
  await executable('uv', `
case "$1" in
  tool) echo "$UV_TOOL_DIR" ;;
  venv) mkdir -p "$4/bin" ;;
  pip)
    test "$2" = install && test "$3" = --python
    echo "$5" >> "$CHECK_INSTALLS"
    printf '#!/bin/sh\\ntest "$1" = -I && test "$2" = -B && test "$3" = -c && test -f "$5"\\n' > "$4"
    printf '#!/bin/sh\\necho --export\\n' > "$(dirname "$4")/harbor"
    chmod +x "$4" "$(dirname "$4")/harbor" ;;
  *) exit 1 ;;
esac`);
  const vars = {
    ...env, PATH: bin + ':' + env.PATH, AGENT_INSIGHT_ENV_FILE: join(directory, 'source.env'),
    PLATFORM_DATA_DIRECTORY: join(directory, 'platform data'), PLATFORM_INSTALL_ARTIFACT_DIRECTORY: directory,
    EVALUATION_HARBOR_PYTHON: '', EVALUATION_HARBOR_CLI: '', UV_TOOL_DIR: join(directory, 'tools'),
    CHECK_INSTALLS: join(directory, 'installs'), CHECK_PATHS: join(directory, 'paths'),
  };
  const start = (overrides = {}) => exec('bash', [join(script, '..', 'start-source.sh'), directory],
    { env: { ...vars, ...overrides }, timeout: 20_000 });
  await assert.rejects(start(), error => error.code === 73 && /Installing server Harbor/.test(error.stderr));
  const paths = await readFile(vars.CHECK_PATHS, 'utf8');
  const [python, cli, store] = paths.trim().split('\n');
  assert.equal(store, join(vars.PLATFORM_DATA_DIRECTORY, 'harbor'));
  assert.ok((await stat(store)).isDirectory());
  assert.match(python, /platform data\/platform-runtime\/runtime-.*\/bin\/python$/);
  assert.equal(cli, join(python, '..', 'harbor'));
  await assert.rejects(start(), error => error.code === 73 && /Server Harbor ready/.test(error.stdout));
  assert.equal(await readFile(vars.CHECK_PATHS, 'utf8'), paths);
  await assert.rejects(start({ EVALUATION_HARBOR_PYTHON: python, EVALUATION_HARBOR_CLI: cli }),
    error => error.code === 73 && /Server Harbor ready/.test(error.stdout));
  assert.equal(await readFile(vars.CHECK_PATHS, 'utf8'), paths);
  await assert.rejects(start({ EVALUATION_HARBOR_PYTHON: 'missing/python' }),
    error => error.code !== 73 && /EVALUATION_HARBOR_PYTHON/.test(error.stderr));
  await assert.rejects(start({ EVALUATION_HARBOR_CLI: 'harbor' }),
    error => error.code !== 73 && /EVALUATION_HARBOR_CLI/.test(error.stderr));
  const settings = await readFile(vars.AGENT_INSIGHT_ENV_FILE, 'utf8');
  await writeFile(vars.AGENT_INSIGHT_ENV_FILE, settings.replace('EVALUATION_HARBOR_STORE=\n', 'EVALUATION_HARBOR_STORE=custom store\n'));
  await assert.rejects(start(), error => error.code === 73);
  assert.equal((await readFile(vars.CHECK_PATHS, 'utf8')).trim().split('\n')[2], join(directory, 'custom store'));
  assert.ok((await stat(join(directory, 'custom store'))).isDirectory());
  assert.equal((await readFile(vars.CHECK_INSTALLS, 'utf8')).trim(), 'harbor==0.27.0');
});

test('source and image deployments provision independent encryption and signing keys and reuse them on restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-deployment-env-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keys = [];
  for (const mode of ['source', 'image']) {
    const path = join(directory, mode + '.env');
    const { stdout, stderr } = await prepare(path, mode);
    const first = await readFile(path, 'utf8');
    const signing = signingKeyFrom(first);
    keys.push(Buffer.from(keyFrom(first), 'base64').toString('hex'), signing);
    assert.ok(!(stdout + stderr).includes(signing));
    assert.match(first, /^EVALUATION_HARBOR_STORE=$/m);
    assert.match(first, /^EVALUATION_HARBOR_VERIFIER_IMAGE=$/m);
    assert.match(first, /^EVALUATION_HARBOR_VERIFIER_PULL_POLICY=missing$/m);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    const custom = first.replace('EVALUATION_HARBOR_VERIFIER_IMAGE=',
      'EVALUATION_HARBOR_VERIFIER_IMAGE=registry.example.test/team/grading');
    await writeFile(path, custom);
    await prepare(path, mode);
    assert.equal(await readFile(path, 'utf8'), custom);
  }
  assert.equal(new Set(keys).size, 4);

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
  await writeFile(source, old, { mode: 0o640 });
  await symlink('existing.env', link);
  await Promise.all(Array.from({ length: 4 }, () => prepare(link, 'source')));
  const filled = await readFile(source, 'utf8');
  assert.ok(filled.startsWith(updated));
  keyFrom(filled);
  signingKeyFrom(filled);
  assert.equal((await stat(source)).mode & 0o777, 0o640);
  await prepare(link, 'image');
  assert.equal(await readFile(source, 'utf8'), filled);

  const blank = join(directory, 'blank.env');
  await writeFile(blank, old + keyName + '="" # auto-generated on upgrade\n' +
    "EVALUATION_BENCHMARK_SIGNING_KEY='' # initialize\n", { mode: 0o600 });
  const upstreamKey = Buffer.alloc(32, 88).toString('base64');
  await prepare(blank, 'image', { [keyName]: upstreamKey });
  assert.equal(keyFrom(await readFile(blank, 'utf8')), upstreamKey);
  signingKeyFrom(await readFile(blank, 'utf8'));
  const configured = old + keyName + '="' + upstreamKey + '" # keep this value\n' +
    'EVALUATION_BENCHMARK_SIGNING_KEY=' + 'a'.repeat(48) + '\nEVALUATION_HARBOR_STORE=/existing/harbor\n';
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

test('verifier version follows runtime inputs independently of the API and grading bundle', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'verifier-version-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const checker = 'deploy/images/verifier_version.py';
  const history = 'extensions/evaluation/benchmarks/harbor/verifier-runtime.json';
  const dockerfile = 'deploy/images/Dockerfile';
  for (const file of [checker, history, dockerfile, 'scripts/package-offline.sh', 'deploy/images/offline_images.py',
    'package.json', 'package-lock.json']) {
    await mkdir(join(cwd, file, '..'), { recursive: true });
    await writeFile(join(cwd, file), await readFile(join(script, '../..', file)));
  }
  const check = () => exec('python3', ['-IB', checker], { cwd });
  const source = await readFile(join(cwd, dockerfile), 'utf8');
  const change = async stage => writeFile(join(cwd, dockerfile), source.replace(' AS ' + stage + '\n',
    ' AS ' + stage + '\nENV TEST_CHANGE=1\n'));
  for (const stage of ['verifier-build', 'api', 'web']) {
    await change(stage);
    assert.equal((await check()).stdout.trim(), runtimeVersion);
  }
  for (const stage of ['evaluation-runtime', 'harbor-verifier']) {
    await change(stage);
    await assert.rejects(check(), /Append a higher version/);
  }
  await writeFile(join(cwd, dockerfile), source);
  const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
  manifest.dependencies['@opencode/cli'] = '99.99.99';
  await writeFile(join(cwd, 'package.json'), JSON.stringify(manifest));
  await assert.rejects(check(), /Append a higher version/);
});
