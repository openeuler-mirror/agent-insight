import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const caseIds = ['001', '002', '003', '004', '005'];
const resultStatuses = new Set(['PASS', 'FAIL', 'BLOCKED']);
const stageStatuses = new Set([...resultStatuses, 'RUNNING']);

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
}

function errorCategory(status, message, stages) {
  if (status === 'BLOCKED') return 'MISSING_PREREQUISITE';
  if (status === 'INCOMPLETE') return 'CASE_INCOMPLETE';
  if (status !== 'FAIL') return undefined;
  if (typeof message === 'string') {
    if (message.startsWith('Expected state did not arrive')) return 'EXPECTED_STATE_TIMEOUT';
    if (message.startsWith('Migration failed.')) return 'STORAGE_MIGRATION_FAILED';
    if (message.startsWith('Service did not start.')) return 'SERVICE_START_FAILED';
  }
  return stages.some(stage => stage.status === 'FAIL') ? 'SCENARIO_CHECK_FAILED' : 'CASE_SETUP_FAILED';
}

async function readCase(run, id) {
  const path = join(run, id);
  const result = await readJson(join(path, 'result.json'));
  const rawStages = result?.stages ?? await readJson(join(path, 'stages.json'));
  const stages = (Array.isArray(rawStages) ? rawStages : []).filter(stage => typeof stage?.name === 'string' &&
    /^[a-z0-9-]{1,64}$/.test(stage.name) &&
    stageStatuses.has(stage.status)).map(({ name, status, elapsedMs }) => ({
    name, status, elapsedMs: Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 ? elapsedMs : undefined,
  }));
  const status = resultStatuses.has(result?.result) ? result.result : stages.length ? 'INCOMPLETE' : 'NOT_RUN';
  return { id, status, stages, errorCategory: errorCategory(status, result?.error, stages) };
}

const directory = process.argv[2];
if (!directory) throw new Error('Pass the core E2E evidence directory.');
await mkdir(directory, { recursive: true, mode: 0o700 });
const entries = await readdir(directory, { withFileTypes: true });
const runs = await Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.startsWith('run-')).map(async entry => {
  const run = join(directory, entry.name);
  const metadata = await readJson(join(run, 'run.json'));
  const revision = typeof metadata?.revision === 'string' && /^[0-9a-f]{40}$/.test(metadata.revision) ? metadata.revision : undefined;
  const cases = await Promise.all(caseIds.map(id => readCase(run, id)));
  return { revision, cases };
}));
const suiteError = runs.every(run => run.cases.every(item => item.status === 'NOT_RUN')) ? 'SUITE_SETUP_FAILED' : undefined;
await writeFile(join(directory, 'failure-summary.json'), JSON.stringify({
  result: 'FAIL', errorCategory: suiteError, runs,
}, null, 2) + '\n', { mode: 0o600 });
