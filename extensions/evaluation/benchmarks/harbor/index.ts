import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { ArtifactStore } from '../../../../packages/core/foundation/storage';
import { maximumHarborJobBundleBytes } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import type {
  HarborBenchmark, ReliabilityCatalog, ReliabilityEvidence,
} from '../../../../packages/core/evaluation/interfaces/harbor-benchmark';
import { validateReliabilityCatalog } from '../../../../packages/core/evaluation/validation/harbor-reliability-catalog';
import { benchmarkError } from '../../../../packages/core/evaluation/validation/benchmark-input';

const script = fileURLToPath(new URL('./job.py', import.meta.url));

export async function readLegacyHarborSnapshots(store: string, python: string,
  cases: readonly { taskId: string; datasetVersion: string }[]): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const child = execFile(python, [script, 'legacy-snapshots', store], { timeout: 300_000, maxBuffer: 2 * 1024 ** 2 }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(cases));
  });
}
interface HarborBundleResponse {
  timeoutSeconds?: number;
  failure?: { code: string; taskId: string; actual: number; limit: number };
}

const bundleLimitCodes = new Set([
  'HARBOR_TASK_BUNDLE_TOO_LARGE', 'HARBOR_TASK_BUNDLE_TOO_MANY_ENTRIES',
  'HARBOR_JOB_EXTRACTED_TOO_LARGE', 'HARBOR_JOB_BUNDLE_TOO_LARGE',
]);

export function createHarborBenchmark(
  store: string, artifacts: ArtifactStore, python = 'python3', defaultTaskMaxExtractedBytes = 64 * 1024 ** 2,
): HarborBenchmark {
  let cachedCatalog: Promise<ReliabilityCatalog> | undefined;

  function run(args: string[], input?: unknown, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const child = execFile(python, [script, ...args], { maxBuffer: 256 * 1024, timeout: 300_000, signal }, (error, stdout) => {
        if (error) return reject(benchmarkError('HARBOR_PROCESS_FAILED', 'unavailable', 'The Harbor helper could not complete its operation.', true));
        try { resolve(JSON.parse(stdout)); } catch (cause) { reject(cause); }
      });
      child.stdin?.on('error', () => undefined);
      if (input !== undefined) child.stdin?.end(JSON.stringify(input));
      else child.stdin?.end();
    });
  }

  return {
    async readDatasetAgentTimeout(cases) {
      const result = await run(['dataset-agent-timeout', store], cases.map(({ taskId, datasetVersion }) => ({ taskId, datasetVersion })));
      if (result && typeof result === 'object' && 'uniformAgentTimeoutSeconds' in result && 'mixedAgentTimeouts' in result) {
        const { uniformAgentTimeoutSeconds, mixedAgentTimeouts } = result;
        if (typeof mixedAgentTimeouts === 'boolean' && (uniformAgentTimeoutSeconds === null ||
            typeof uniformAgentTimeoutSeconds === 'number' && Number.isFinite(uniformAgentTimeoutSeconds) && uniformAgentTimeoutSeconds > 0)) {
          return { uniformAgentTimeoutSeconds, mixedAgentTimeouts };
        }
      }
      throw benchmarkError('HARBOR_SNAPSHOT_INVALID', 'invalid-content', 'Invalid timeout in the Harbor Task snapshot.');
    },
    reliabilityCatalog(signal) {
      cachedCatalog ??= run(['reliability-catalog'], undefined, signal).then(validateReliabilityCatalog).catch(error => {
        cachedCatalog = undefined;
        throw error;
      });
      return cachedCatalog;
    },
    async taskBudgets(context, cases) {
      const result = await run(['task-budgets', store],
        cases.map(({ datasetVersion, taskId }) => ({ datasetVersion, taskId })), context.signal) as
        { requiredTimeoutSeconds?: unknown };
      if (typeof result?.requiredTimeoutSeconds !== 'number' || !Number.isFinite(result.requiredTimeoutSeconds) || result.requiredTimeoutSeconds < 0) {
        throw benchmarkError('HARBOR_PROCESS_FAILED', 'unavailable', 'The Harbor task budget helper returned an invalid response.', true);
      }
      return { requiredTimeoutSeconds: result.requiredTimeoutSeconds };
    },
    async bundle(context, cases, settings) {
      const work = await mkdtemp(join(tmpdir(), 'insight-harbor-bundle-'));
      try {
        const path = join(work, 'job.zip');
        const taskMaxExtractedBytes = settings.taskMaxExtractedBytes ?? defaultTaskMaxExtractedBytes;
        const result = await run(['bundle', store, path], { source: 'snapshot', cases, taskMaxExtractedBytes,
          ...(settings.agentSkill && { agentSkill: settings.agentSkill }),
          executionConcurrency: Math.min(cases.length, settings.concurrency, 1000), agentTimeoutOverrideSeconds: settings.timeoutSeconds },
        context.signal) as HarborBundleResponse;
        const failure = result?.failure;
        if (failure && bundleLimitCodes.has(failure.code) && cases.some(item => item.taskId === failure.taskId) &&
          Number.isSafeInteger(failure.actual) && Number.isSafeInteger(failure.limit) && failure.actual > failure.limit && failure.limit > 0) {
          const unit = failure.code === 'HARBOR_TASK_BUNDLE_TOO_MANY_ENTRIES' ? '' : ' B';
          throw benchmarkError(failure.code, 'payload-too-large', `${failure.taskId} · ${failure.actual}${unit} > ${failure.limit}${unit}`);
        }
        const timeoutSeconds = result?.timeoutSeconds;
        if (typeof timeoutSeconds !== 'number' || !Number.isSafeInteger(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 30 * 86400) {
          throw benchmarkError('HARBOR_JOB_TIMEOUT_INVALID', 'invalid-input', 'The planned Harbor Job exceeds the execution budget.');
        }
        if ((await stat(path)).size > maximumHarborJobBundleBytes) {
          throw benchmarkError('HARBOR_BUNDLE_TOO_LARGE', 'payload-too-large', 'The selected Harbor Task bundle is too large.');
        }
        return { artifact: await artifacts.put(context, createReadStream(path)), timeoutSeconds, taskMaxExtractedBytes };
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
    async verify(context, trial, result) {
      const work = await mkdtemp(join(tmpdir(), 'insight-harbor-verify-'));
      try {
        const path = join(work, 'trial.json');
        await pipeline(await artifacts.read(context, result), createWriteStream(path, { mode: 0o600 }), { signal: context.signal });
        const checked = await run(['verify', path, work, '--store', store], trial, context.signal) as {
          runId?: string;
          agentIssue?: 'tool_timeout' | 'interrupted';
          rewards?: Record<string, number>;
          failure?: { code: string; message: string };
          reliabilityEvidence?: ReliabilityEvidence;
        };
        async function putArchive(filename: string) {
          const archivePath = join(work, filename);
          const present = await stat(archivePath).then(item => item.isFile(), error => {
            if (error.code === 'ENOENT') return false;
            throw error;
          });
          return present ? artifacts.put(context, createReadStream(archivePath)) : undefined;
        }
        const [evidence, reliabilityEvidenceArchive, agentEvidenceArchive] = await Promise.all([
          putArchive('verifier.zip'),
          putArchive('reliability.zip'),
          putArchive('agent.zip'),
        ]);
        const archives = {
          evidence,
          ...(reliabilityEvidenceArchive && { reliabilityEvidenceArchive }),
          ...(agentEvidenceArchive && { agentEvidenceArchive }),
          ...(checked.reliabilityEvidence && { reliabilityEvidence: checked.reliabilityEvidence }),
        };
        if (checked.failure) return { failure: checked.failure, ...archives };
        if (checked.runId !== trial.runId || !checked.rewards || !Object.values(checked.rewards).every(Number.isFinite)) {
          return {
            failure: { code: 'HARBOR_RESULT_INVALID', message: 'The Harbor Trial could not be verified.' },
            ...(agentEvidenceArchive && { agentEvidenceArchive }),
          };
        }
        return { rewards: checked.rewards, agentIssue: checked.agentIssue, ...archives };
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
  };
}
