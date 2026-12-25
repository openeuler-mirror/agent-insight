import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const requiredStages = {
  '001': [
    'login', 'model', 'client-install',
  ],
  '002': [
    'client-install', 'native-execution', 'trace', 'continued-session',
    'trace-ui', 'agent-ui',
  ],
  '003': [
    'skill-upload', 'skill-generation', 'static-assessment-and-baseline', 'private-dataset',
    'install-opencode', 'baseline-opencode', 'baseline-trace-ui', 'baseline-experiment',
    'diagnosis', 'optimize-skill', 'candidate-opencode', 'candidate-retest',
    'publish-verify-and-activate',
  ],
  '004': [
    'trace-fixture', 'baseline-run', 'baseline-evaluation', 'diagnosis',
    'formal-skill-binding', 'optimization', 'candidate-run', 'candidate-evaluation',
    'persistence', 'unreviewed-execution-query', 'benchmark-artifact-diagnosis',
  ],
  '005': [
    'ras-config', 'shared-device-connection', 'native-fault-interruption', 'same-device-recovery',
    'interrupted-trace-ui', 'reliability-evaluation',
  ],
};
export const gradingCases = new Set(['003', '004', '005']);

export function gradingEvidence(raw, expectedMode) {
  if (raw?.score !== 100 || raw.trialVerified !== true) return;
  if (expectedMode !== undefined && raw.mode !== expectedMode) return;
  if (raw.mode !== 'process' && raw.mode !== 'docker') return;
  const key = raw.mode === 'docker' ? 'imageId' : 'bundleDigest';
  if (typeof raw[key] !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(raw[key])) return;
  return { mode: raw.mode, [key]: raw[key], score: 100, trialVerified: true };
}

export const gradingErrors = new Set([
  'VERIFIER_DOCKER_CLI_MISSING', 'VERIFIER_DOCKER_UNAVAILABLE', 'VERIFIER_PYTHON_UNAVAILABLE',
  'VERIFIER_IMAGE_INVALID', 'VERIFIER_IMAGE_MISSING', 'VERIFIER_PULL_FAILED', 'VERIFIER_CHECK_FAILED',
  'VERIFIER_PREFLIGHT_FAILED', 'VERIFIER_FIXTURE_FAILED', 'VERIFIER_TRIAL_FAILED', 'VERIFIER_RESULT_INVALID',
]);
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
    if (gradingErrors.has(message)) return message;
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
  const status = result?.id === id && resultStatuses.has(result?.result) ? result.result : stages.length ? 'INCOMPLETE' : 'NOT_RUN';
  let grading;
  if (gradingCases.has(id)) {
    const proof = await readJson(join(path, 'grading.json'));
    // Verify the persisted Harbor UUID locally. Only its presence leaves the job.
    if (typeof proof?.trialId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(proof.trialId)) {
      grading = gradingEvidence({ ...proof, trialVerified: true });
    }
  }
  return { id, status, stages, grading, errorCategory: errorCategory(status, result?.error, stages) };
}

// The private evidence contains model requests, account data and Trace bodies.
// Only publish the bounded stage projection and a diagnostic category.
export async function readCaseSummary(directory, id, revision) {
  const entries = await readdir(directory, { withFileTypes: true });
  const runs = entries.filter(entry => entry.isDirectory() && entry.name.startsWith('run-'));
  if (runs.length === 1) {
    const path = join(directory, runs[0].name);
    const metadata = await readJson(join(path, 'run.json'));
    if (metadata?.revision === revision && metadata.modelMode === 'local-protocol-fixture') {
      return readCase(path, id);
    }
  }
  return { id, status: 'INCOMPLETE', stages: [], errorCategory: 'SUITE_SETUP_FAILED' };
}
