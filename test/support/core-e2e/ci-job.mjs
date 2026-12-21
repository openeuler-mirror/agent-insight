import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { compileWeb } from './harness.mjs';
import { aggregate, phases, project, publishReport, pythonCounts, tapCounts } from './ci-report.mjs';
import { readCaseSummary } from './ci-failure-summary.mjs';

const [phase, directory] = process.argv.slice(2);
assert.ok(phase === 'collect' || phases.includes(phase));
const root = resolve(directory);
const context = {
  runId: process.env.ATOMGIT_RUN_ID,
  attempt: Number(process.env.ATOMGIT_RUN_ATTEMPT || 1),
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
};
assert.match(context.runId, /^[a-f0-9]{32}$/);
assert.match(context.revision, /^[a-f0-9]{40}$/);
assert.ok(Number.isSafeInteger(context.attempt) && context.attempt > 0);
if (phase === 'build' && process.env.ATOMGIT_OUTPUT) {
  await appendFile(process.env.ATOMGIT_OUTPUT, 'tested_sha=' + context.revision + '\n');
}

// Stream test output to the job log. Only a bounded tail is needed for the
// counters. Do not expose the platform token to npm or test subprocesses.
const { ATOMGIT_TOKEN, ...env } = process.env;
async function run(command, args, overrides = {}) {
  const child = spawn(command, args, { env: { ...env, ...overrides }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { process.stdout.write(chunk); stdout = (stdout + chunk).slice(-8192); });
  child.stderr.on('data', chunk => { process.stderr.write(chunk); stderr = (stderr + chunk).slice(-8192); });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  return { ok: code === 0, stdout, stderr };
}

async function install() {
  const prefixes = phase === 'build' ? ['apps/web'] : ['.', 'apps/web', 'test/support/core-e2e'];
  for (const prefix of prefixes) {
    const install = await run('npm', ['ci', '--no-audit', '--no-fund', '--prefix', prefix],
      { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' });
    assert.ok(install.ok, 'Dependency installation failed in ' + prefix);
  }
}

async function unitTests() {
  const python = '/opt/harbor/bin/python';
  const harborEnv = {
    INSIGHT_TEST_OPENCODE_V2: process.env.CORE_E2E_OPENCODE_BINARY,
    PYTHONDONTWRITEBYTECODE: '1', LITELLM_LOCAL_MODEL_COST_MAP: 'True',
  };
  const runtime = await run('/opt/harbor/bin/uv', ['--version']);
  const versions = await run(python, ['-c', [
    'import sys, os, importlib.metadata as m',
    'print(sys.version, m.version("harbor"))',
    'assert os.access(os.environ["INSIGHT_TEST_OPENCODE_V2"], os.X_OK)',
    'assert sys.version_info[:2] == (3, 12) and m.version("harbor") == "0.27.0"',
  ].join('\n')], harborEnv);
  const harbor = await run(python, ['-m', 'unittest', 'discover', '-s', 'test/UT/extensions/evaluation/harbor',
    '-p', '*_test.py'], harborEnv);
  const contracts = await run(process.execPath, ['--test', '--test-reporter=tap', 'test/ST/e2e/ci-workflow.test.mjs']);
  const checks = tapCounts(contracts.stdout);
  const checked = contracts.ok && checks?.pass > 0 && checks.tests === checks.pass;
  // Bound file concurrency so device subprocesses can meet heartbeat deadlines.
  const node = await run('node_modules/.bin/tsx', ['--test', '--test-reporter=tap', '--test-concurrency=2', 'test/UT/**/*.test.ts']);
  const ok = checked && [runtime, versions, harbor, node].every(result => result.ok);
  return { status: ok ? 'PASS' : 'FAIL', contracts: checked, node: tapCounts(node.stdout),
    harbor: pythonCounts(harbor.stderr), errorCategory: ok ? undefined : 'UNIT_TESTS' };
}

async function scenario() {
  const build = join(root, 'build');
  const metadata = JSON.parse(await readFile(join(build, 'context.json'), 'utf8'));
  const evidence = await mkdtemp(join(root, 'private-'));
  const result = await run(process.execPath, ['--test', 'test/ST/e2e/core-e2e.test.mjs'], {
    CORE_E2E_ARTIFACTS: evidence, CORE_E2E_CASES: phase, CORE_E2E_WEB_BUILD: build,
  });
  const row = await readCaseSummary(evidence, phase, context.revision);
  if (!result.ok && row.status === 'PASS') Object.assign(row, { status: 'FAIL', errorCategory: 'TEST_PROCESS' });
  return { ...row, digest: metadata.digest };
}

async function execute() {
  const start = Date.now();
  let errorCategory = 'DEPENDENCIES', data;
  try {
    await install();
    if (phase === 'build') {
      errorCategory = 'WEB_BUILD';
      const { buildId, digest } = await compileWeb(join(root, 'build'), context);
      data = { status: 'PASS', buildId, digest };
    } else if (phase === 'ut') {
      errorCategory = 'UNIT_TESTS';
      data = await unitTests();
    } else {
      errorCategory = 'WEB_ARCHIVE';
      data = await scenario();
    }
  } catch (error) {
    console.error(error);
    data = { status: 'FAIL', errorCategory };
  }
  const row = project(phase, { ...data, id: phase, elapsedMs: Date.now() - start }, env.CORE_E2E_GRADING ?? 'docker');
  return { ...context, phase, status: row.status, row };
}

async function collect() {
  const reports = {};
  for (const id of phases) {
    try {
      reports[id] = JSON.parse(await readFile(join(root, 'inputs', id, 'report.json'), 'utf8'));
    } catch { console.error('Missing or unreadable report for ' + id); }
  }
  return aggregate(context, reports, JSON.parse(process.env.E2E_JOB_RESULTS_JSON), env.CORE_E2E_GRADING);
}

await mkdir(root, { recursive: true });
const report = phase === 'collect' ? await collect() : await execute();
await publishReport(join(root, 'public'), report);
if (report.status !== 'PASS') process.exitCode = 1;
