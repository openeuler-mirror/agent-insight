import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { scan } from '../../support/core-e2e/ci-comment.mjs';
import { readCaseSummary, requiredStages } from '../../support/core-e2e/ci-failure-summary.mjs';
import { aggregate, markdown, phases, prGradingMode, project, pythonCounts, tapCounts } from '../../support/core-e2e/ci-report.mjs';
import { verifyWeb } from '../../support/core-e2e/harness.mjs';
import { checkProcessEvaluators } from '../../support/core-e2e/process-api.mjs';

const context = { revision: 'a'.repeat(40), attempt: 1, runId: 'b'.repeat(32) };
const digest = '1'.repeat(64);
const grading = { mode: 'process', bundleDigest: 'sha256:' + digest, score: 100, trialVerified: true };
const dockerGrading = { mode: 'docker', imageId: 'sha256:' + digest, score: 100, trialVerified: true };
const success = Object.fromEntries(phases.map(id => [id, 'success']));
const jobIds = ['build', 'ut', 'case_001', 'case_002', 'case_003', 'case_004', 'case_005', 'collect'];
const node = tapCounts('# tests 4\n# suites 0\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 35.1\n');
const harbor = pythonCounts('Ran 9 tests in 0.019s\n\nOK (skipped=2)\n');

function reports() {
  const rows = {};
  for (const id of phases) {
    const data = id === 'build' ? { buildId: 'web', digest } : id === 'ut' ? { node, harbor, contracts: true } :
      { digest, stages: requiredStages[id].map(name => ({ name, status: 'PASS', elapsedMs: 3 })) };
    if (['003', '004', '005'].includes(id)) data.grading = { ...grading };
    rows[id] = { ...context, phase: id, status: 'PASS', row: structuredClone({ ...data, id, status: 'PASS', elapsedMs: 47 }) };
  }
  return rows;
}

test('only a trusted master job can publish, while all seven PR jobs feed one mandatory gate', async () => {
  const workflow = async file => parse(await readFile('.atomgit/workflows/' + file + '.yml', 'utf8'));
  const { jobs, permissions } = await workflow('pr-e2e');
  assert.deepEqual(permissions, { repository: 'read', pr: 'read' });
  assert.deepEqual(Object.keys(jobs), jobIds);
  assert.equal(prGradingMode, 'process');
  assert.deepEqual(jobs.collect.needs, jobIds.slice(0, -1));
  assert.match(jobs.collect.if, /always\(\)/);
  const inputs = jobs.collect.steps.filter(s => s.uses === 'download-artifact');
  assert.deepEqual(inputs.map(s => s.with.name), phases.map(id => 'e2e-result-' + id));
  for (const [index, key] of jobIds.entries()) {
    const job = jobs[key], phase = phases[index] ?? 'collect';
    const runner = job.steps.find(s => s.id === 'phase');
    assert.ok(runner.run.includes('ci-job.mjs ' + phase + ' '));
    assert.equal(job.container.image, jobs.build.container.image);
    if (key !== 'build' && key !== 'collect') assert.deepEqual(job.needs, ['build']);
    const upload = job.steps.at(-1);
    assert.match(upload.if, /always\(\)/);
    assert.equal(upload.with.name, phase === 'collect' ? 'pr-e2e' : 'e2e-result-' + phase);
    assert.ok(upload.with.path.endsWith('/public'));
    if (['003', '004', '005'].includes(phase)) {
      assert.equal(runner.env.EVALUATION_HARBOR_PYTHON, '/opt/harbor/bin/python');
      assert.equal(runner.env.CORE_E2E_GRADING, prGradingMode);
    } else assert.equal(runner.env?.CORE_E2E_GRADING, undefined);
    if (key.startsWith('case_')) {
      assert.equal(job.steps.find(s => s.uses === 'download-artifact').with.name, 'e2e-build');
      const source = await readFile('test/ST/e2e/core-e2e-' + phase + '.mjs', 'utf8');
      assert.deepEqual([...source.matchAll(/await stage\('([^']+)'/g)].map(m => m[1]), requiredStages[phase]);
    }
  }
  const publisher = await workflow('pr-result-comment');
  assert.equal(publisher.on.pull_request, undefined);
  assert.equal(publisher.on.schedule[0].cron, '*/5 * * * *');
  assert.match(publisher.jobs.publish.if, /refs\/heads\/master/);
  assert.equal(publisher.jobs.publish.steps[0].with.ref, '${{ atomgit.sha }}');
  assert.equal(publisher.jobs.publish.container.image, jobs.build.container.image);
  assert.equal(publisher.permissions.note, 'write');
});

test('fail closed on missing, skipped, blocked, stale, interrupted or inconsistent evidence', () => {
  assert.equal(node.pass, 3);
  assert.equal(harbor.pass, 7);
  assert.equal(pythonCounts('Ran 4 tests in 0.1s\n\nFAILED (errors=1, failures=1, skipped=1)').fail, 2);
  assert.equal(tapCounts('# tests 2\n# pass 2\n'), undefined);
  assert.equal(aggregate(context, reports(), success).status, 'PASS');
  for (const alter of [
    r => delete r.ut, r => r.ut.attempt++, r => r.build.revision = 'd'.repeat(40),
    r => r.ut.status = 'FAIL', r => r.ut.row.node.fail++, r => delete r.ut.row.harbor, r => r.ut.row.contracts = false,
    r => r['001'].row.stages.pop(), r => r['002'].runId = 'stale', r => r['003'].row.digest = '2'.repeat(64),
    r => delete r['003'].row.grading, r => r['004'].row.grading.bundleDigest = 'invalid', r => r['005'].row.grading.score = 0,
    r => delete r['005'].row.grading.trialVerified, r => r['004'].row.grading.mode = 'docker',
    r => r['004'].row.status = 'BLOCKED', r => r['005'].row.stages[0].status = 'RUNNING',
  ]) {
    const rows = reports();
    alter(rows);
    assert.equal(aggregate(context, rows, success).status, 'FAIL', String(alter));
  }
  for (const state of ['failure', 'skipped', 'cancelled', undefined]) {
    assert.equal(aggregate(context, reports(), { ...success, '005': state }).status, 'FAIL');
  }
  const raw = reports()['002'].row;
  raw.stages[0].details = 'private details';
  raw.error = 'private error';
  assert.doesNotMatch(JSON.stringify(project('002', raw)), /private/);
});

test('process grading only accepts pinned presets and requires process evidence', () => {
  const item = { ref: { key: 'preset-text-exact-match', version: '1.0.0' } };
  checkProcessEvaluators([item]);
  for (const other of [{ ...item, custom: {} }, { ref: { ...item.ref, version: '2.0.0' } },
    { ref: { ...item.ref, key: 'unknown' } }]) {
    assert.throws(() => checkProcessEvaluators([item, other]), /preset evaluators/);
  }
  const rows = reports();
  rows['003'].row.grading = { imageId: 'sha256:' + digest, score: 100 };
  assert.equal(aggregate(context, rows, success).status, 'FAIL');
});

test('grading reports validate the expected runtime and omit private evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ci-grading-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = join(dir, 'run-test'), path = join(run, '003');
  await mkdir(path, { recursive: true });
  await writeFile(join(run, 'run.json'), JSON.stringify({ ...context, modelMode: 'local-protocol-fixture' }));
  const trialId = '00000000-0000-4000-8000-000000000001';
  const read = async () => ({ ...await readCaseSummary(dir, '003', context.revision), digest, elapsedMs: 1 });
  const fixture = reports()['003'].row;
  await writeFile(join(path, 'result.json'), JSON.stringify({ id: '003', result: 'PASS', stages: fixture.stages }));
  for (const proof of [grading, dockerGrading]) {
    const { mode, score } = proof;
    const otherMode = mode === 'process' ? 'docker' : 'process';
    const key = mode === 'process' ? 'bundleDigest' : 'imageId';
    for (const invalid of [undefined, 'not-a-trial']) {
      await writeFile(join(path, 'grading.json'), JSON.stringify({ ...proof, trialId: invalid }));
      assert.equal(project('003', await read(), mode).errorCategory, 'REPORT_INVALID');
    }
    await writeFile(join(path, 'grading.json'), JSON.stringify({ mode, score, [key]: proof[key], trialId, token: 'private' }));
    const row = await read();
    assert.deepEqual(row.grading, proof);
    assert.equal(project('003', row).status, 'PASS');
    assert.equal(project('003', row, mode).status, 'PASS');
    assert.equal(project('003', row, otherMode).errorCategory, 'REPORT_INVALID');
    for (const invalid of [undefined, { [key]: undefined }, { [key]: 'sha256:abc' }, { score: 99 }, { trialVerified: false }]) {
      const bad = { ...row, grading: invalid && { ...proof, ...invalid } };
      assert.equal(project('003', bad, mode).errorCategory, 'REPORT_INVALID');
    }
    const cases = reports();
    for (const id of ['003', '004', '005']) cases[id].row.grading = row.grading;
    const result = aggregate(context, cases, success, mode);
    assert.equal(result.status, 'PASS');
    assert.match(markdown(result.rows), mode === 'docker' ? /Docker 评分自检/ : /进程评分自检/);
    assert.equal(aggregate(context, cases, success, otherMode).status, 'FAIL');
    if (mode === 'docker') assert.equal(aggregate(context, cases, success).status, 'FAIL');
  }
  await writeFile(join(path, 'grading.json'), JSON.stringify({ ...grading, trialId, token: 'private' }));
  for (const error of ['VERIFIER_DOCKER_CLI_MISSING', 'VERIFIER_DOCKER_UNAVAILABLE', 'VERIFIER_CHECK_FAILED',
    'VERIFIER_PYTHON_UNAVAILABLE', 'VERIFIER_PULL_FAILED', 'VERIFIER_TRIAL_FAILED', 'VERIFIER_RESULT_INVALID',
    'VERIFIER_DOCKER_UNAVAILABLE private']) {
    await writeFile(join(path, 'result.json'), JSON.stringify({ id: '003', result: 'FAIL', error }));
    const row = project('003', await readCaseSummary(dir, '003', context.revision));
    assert.equal(row.errorCategory, error.includes('private') ? 'CASE_SETUP_FAILED' : error);
    assert.deepEqual(row.grading, grading);
    assert.doesNotMatch(JSON.stringify(row), /private/);
  }
});

test('a Web artifact must belong to this commit and attempt and retain its checksum', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ci-archive-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const metadata = { ...context, port: 41401, digest: createHash('sha256').update('build').digest('hex') };
  await writeFile(join(dir, 'context.json'), JSON.stringify(metadata));
  await writeFile(join(dir, 'compiled.tar.gz'), 'build');
  assert.equal((await verifyWeb(dir, context)).port, 41401);
  await assert.rejects(verifyWeb(dir, { ...context, attempt: 2 }), /Wrong build/);
  await writeFile(join(dir, 'compiled.tar.gz'), 'other');
  await assert.rejects(verifyWeb(dir, context), /Corrupt/);
});

const repository = 'team/project', writer = { login: 'action-bot', id: 'bot' };
function fixture() {
  const now = Date.now();
  const run = { workflow_run_id: context.runId, workflow_id: 'f'.repeat(32), event: 'MR', pull_request_id: '8',
    file_path: '.atomgit/workflows/pr-e2e.yml', status: 'COMPLETED', start_time: now - 5000, end_time: now,
    head_sha: 'c'.repeat(40), run_number: 15, attempt: 1 };
  const jobs = jobIds.map(identifier => ({ identifier, status: 'COMPLETED' }));
  const comments = [{ id: 10, user: { login: writer.login, id: 'other' }, body: '<!-- agent-insight-actions-result:v1 {} -->' }];
  let artifact, bytes, reads = 0;
  const api = {
    comments, run, jobs,
    archive(report) {
      bytes = execFileSync('python3', ['-I', '-c', 'import io,sys,zipfile\nbuf=io.BytesIO()\nwith zipfile.ZipFile(buf,"w") as z: z.writestr("report.json",sys.stdin.buffer.read())\nsys.stdout.buffer.write(buf.getvalue())'],
        { input: JSON.stringify(report) });
      artifact = { id: 4, name: 'pr-e2e', workflow_run_id: context.runId, workflow_id: run.workflow_id,
        created_at: new Date().toISOString(), size_bytes: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
    },
    async get(route) {
      if (!route) return { full_name: repository, default_branch: 'master' };
      if (route === '/pulls/8') return { number: 8, head: { sha: api.changed && ++reads > 1 ? 'd'.repeat(40) : run.head_sha },
        base: { ref: 'master' }, state: 'open' };
      if (route.startsWith('/actions/runs?')) return { workflow_runs: [run] };
      if (route.startsWith('/pulls/8/comments?')) return comments;
      if (route.endsWith('/jobs')) return { jobs };
      if (route.endsWith('/artifacts')) return { artifacts: [artifact] };
      if (route.endsWith(context.runId)) return run;
      if (route.endsWith(context.revision)) return { sha: context.revision, parents: [{ sha: 'e'.repeat(40) }, { sha: run.head_sha }] };
      throw Error('Unexpected route ' + route);
    },
    async download() { return api.corrupt ? Buffer.alloc(bytes.length) : bytes; },
    async save(number, id, body) {
      assert.equal(number, 8);
      if (id) {
        assert.equal(id, 11);
        comments[1].body = body;
      } else comments.push({ id: 11, user: writer, body });
    },
  };
  api.archive(aggregate(context, reports(), success));
  return api;
}

test('publisher previews, creates once and updates only the bot comment on a failed rerun', async () => {
  const api = fixture();
  const update = async (publish = true) => (await scan(api, repository, { writer, publish }))[0].result;
  assert.match(await update(false), /验证结果 · 通过/);
  assert.equal(api.comments.length, 1);
  assert.equal(await update(), 'PUBLISHED');
  assert.equal(await update(), 'UNCHANGED');
  api.run.attempt++;
  api.run.status = api.jobs[4].status = 'FAILED';
  const failed = aggregate(context, reports(), { ...success, '003': 'failure' });
  failed.attempt = 2;
  failed.rows[4].error = 'sensitive internal details';
  api.archive(failed);
  assert.equal(await update(), 'UPDATED');
  assert.equal(api.comments.length, 2);
  assert.match(api.comments[1].body, /验证结果 · 失败/);
  assert.doesNotMatch(api.comments[1].body, /sensitive/);
});

test('publisher rejects stale reports, a changed PR head and historical one-job runs', async () => {
  const api = fixture();
  const docker = reports();
  for (const id of ['003', '004', '005']) docker[id].row.grading = dockerGrading;
  api.archive(aggregate(context, docker, success, 'docker'));
  assert.match((await scan(api, repository, { writer }))[0].result, /无法校验/);
  api.archive(aggregate(context, reports(), success));
  api.run.attempt++;
  const [preview] = await scan(api, repository, { writer });
  assert.match(preview.result, /无法校验/);
  api.run.attempt--;
  api.corrupt = true;
  assert.match((await scan(api, repository, { writer }))[0].result, /无法校验/);
  api.corrupt = false;
  api.changed = true;
  assert.equal((await scan(api, repository, { publish: true, writer }))[0].result, 'STALE');
  api.changed = false;
  api.jobs.splice(0, 7);
  assert.equal((await scan(api, repository, { publish: true, writer }))[0].result, 'LEGACY_SINGLE_JOB');
  assert.equal(api.comments.length, 1);
});
