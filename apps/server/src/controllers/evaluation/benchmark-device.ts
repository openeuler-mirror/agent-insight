import type { WorkspaceContext } from '../../../../../packages/core/foundation/common/context/call-context';
import { deviceBenchmarkKind, supportsHarborJob, supportsHarborPreparation, type HarborCaseResult, type HarborJobProgress,
  type HarborJobResult, type HarborPreparationResult } from '../../../../../packages/core/foundation/device-protocol/benchmark-execution';
import type { BenchmarkDeviceSocket, BenchmarkExecutionCompletion } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import { benchmarkError, benchmarkString } from '../../../../../packages/core/evaluation/validation/benchmark-input';
import type { DeviceSocketState } from '../../../../../packages/core/foundation/device-protocol/schemas/socket';
import { parseBenchmarkDeviceProgress, parseBenchmarkDeviceResult, parseHarborJobResult } from './benchmark';
import type { DeviceSocketHandler } from '../foundation/device-protocol/device-execution-socket';

function isHarborJobProgress(input: unknown): input is { kind: 'harbor-job' } {
  return Boolean(input && typeof input === 'object' && 'kind' in input && input.kind === 'harbor-job');
}

function parseHarborProgress(input: unknown): HarborJobProgress | undefined {
  if (!isHarborJobProgress(input)) return;
  const completedTrials = 'completedTrials' in input ? input.completedTrials : undefined;
  if (typeof completedTrials !== 'number' || !Number.isSafeInteger(completedTrials) || completedTrials < 0 || completedTrials > 2000) {
    throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'Invalid Harbor Trial progress.');
  }
  const started = 'startedRunIds' in input ? input.startedRunIds : undefined;
  if (started !== undefined && (!Array.isArray(started) || started.length > 2000)) {
    throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'Invalid Harbor Trial progress.');
  }
  const startedRunIds = started?.map(value => benchmarkString(value, 'runId'));
  const timestamps = 'startedAtByRunId' in input ? input.startedAtByRunId : undefined;
  let startedAtByRunId: Record<string, number> | undefined;
  if (timestamps !== undefined) {
    if (!timestamps || typeof timestamps !== 'object' || Array.isArray(timestamps)) {
      throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'Invalid Harbor Trial start times.');
    }
    const ids = new Set(startedRunIds);
    startedAtByRunId = Object.create(null) as Record<string, number>;
    for (const [id, time] of Object.entries(timestamps)) {
      if (!ids.has(id) || typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0) {
        throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'Invalid Harbor Trial start time.');
      }
      startedAtByRunId[id] = time;
    }
  }
  const scoring = 'scoringStartedAtByRunId' in input ? input.scoringStartedAtByRunId : undefined;
  let scoringStartedAtByRunId: Record<string, number> | undefined;
  if (scoring !== undefined) {
    if (!scoring || typeof scoring !== 'object' || Array.isArray(scoring) || Object.keys(scoring).length > 2000) {
      throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'Invalid Harbor Trial scoring start times.');
    }
    scoringStartedAtByRunId = Object.create(null) as Record<string, number>;
    for (const [id, time] of Object.entries(scoring)) {
      if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0) {
        throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'Invalid Harbor Trial scoring start time.');
      }
      scoringStartedAtByRunId[benchmarkString(id, 'runId')] = time;
    }
  }
  return { kind: 'harbor-job', completedTrials, ...(startedRunIds && { startedRunIds }),
    ...(startedAtByRunId && { startedAtByRunId }), ...(scoringStartedAtByRunId && { scoringStartedAtByRunId }) };
}

function parseHarborCaseResult(input: unknown): HarborCaseResult<BenchmarkExecutionCompletion> | undefined {
  if (!input || typeof input !== 'object' || !('kind' in input) || input.kind !== 'harbor-case') return;
  return { kind: 'harbor-case', runId: benchmarkString('runId' in input ? input.runId : undefined, 'runId'),
    completion: parseBenchmarkDeviceResult('completion' in input ? input.completion : undefined) };
}

export function createBenchmarkDeviceHandler(nativeBenchmark: {
  deviceSocket: BenchmarkDeviceSocket;
  completeHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number, result: HarborJobResult): Promise<DeviceSocketState>;
  progressHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number, progress: HarborJobProgress): Promise<'received'>;
  completeHarborCase(context: WorkspaceContext, clientId: string, id: string, attempt: number,
    result: HarborCaseResult<BenchmarkExecutionCompletion>): Promise<void>;
  renewHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number): Promise<void>;
  completeHarborPreparation?(context: WorkspaceContext, clientId: string, id: string, attempt: number, result: HarborPreparationResult): Promise<DeviceSocketState>;
  stopHarborJob(context: WorkspaceContext, clientId: string, active: { messageId: string; attempt: number }): Promise<boolean>;
}, registeredDeviceOwner: (context: WorkspaceContext & { ownerId?: string }) => WorkspaceContext): DeviceSocketHandler {
  const benchmarkDevice = nativeBenchmark.deviceSocket;
  return {
    type: deviceBenchmarkKind, version: '1', harborLane: true,
    publicInventory: inventory => supportsHarborJob(inventory) && inventory && typeof inventory === 'object' &&
      'harborAgentSkill' in inventory && inventory.harborAgentSkill === true ? {
        harborAgentSkill: true, ...('harborSkillGroups' in inventory && inventory.harborSkillGroups === true && { harborSkillGroups: true }),
      } : {},
    independentProgress: isHarborJobProgress,
    register: (context, clientId, inventory) => benchmarkDevice.register(registeredDeviceOwner(context), clientId,
      supportsHarborJob(inventory), supportsHarborPreparation(inventory)),
    unregister: (context, clientId) => benchmarkDevice.unregister(registeredDeviceOwner(context), clientId),
    refresh: (context, candidates) => benchmarkDevice.refresh(context, candidates.flatMap(({ clientId, context }) =>
      context.ownerId ? [{ clientId, ownerId: context.ownerId }] : [])),
    async readyClients(context, candidates, lane) {
      const owned = candidates.filter(({ context }) => context.ownerId);
      const [legacy, harbor, preparations] = await Promise.all([
        lane === 'harbor' ? [] : benchmarkDevice.readyClients(context, owned.map(({ clientId }) => clientId)),
        lane === 'standard' ? [] : benchmarkDevice.readyClients(context,
          owned.filter(({ inventory }) => supportsHarborJob(inventory)).map(({ clientId }) => clientId), true, false, lane === 'harbor'),
        lane === 'standard' ? [] : benchmarkDevice.readyClients(context,
          owned.filter(({ inventory }) => supportsHarborPreparation(inventory)).map(({ clientId }) => clientId), true, true),
      ]);
      return [...legacy, ...harbor, ...preparations];
    },
    claim: (context, clientId, inventory, lane) => benchmarkDevice.claim(registeredDeviceOwner(context), clientId,
      lane !== 'standard' && supportsHarborJob(inventory), lane !== 'standard' && supportsHarborPreparation(inventory), lane),
    async acknowledge(context, clientId, { messageId, attempt, receivedDigest }) {
      return (await benchmarkDevice.acknowledge(registeredDeviceOwner(context), clientId, messageId, { attempt, receivedDigest })).state;
    },
    renew: (context, clientId, active) => nativeBenchmark.renewHarborJob(
      registeredDeviceOwner(context), clientId, active.messageId, active.attempt),
    async progress(context, clientId, { messageId, attempt, progress }) {
      const owner = registeredDeviceOwner(context);
      const jobProgress = parseHarborProgress(progress);
      if (jobProgress) return { state: await nativeBenchmark.progressHarborJob(owner, clientId, messageId, attempt, jobProgress) };
      return benchmarkDevice.progress(owner, clientId, messageId, { attempt, progress: parseBenchmarkDeviceProgress(progress) });
    },
    async complete(context, clientId, { messageId, attempt, result }) {
      const owner = registeredDeviceOwner(context);
      if (nativeBenchmark.completeHarborPreparation && result && typeof result === 'object' && 'kind' in result && result.kind === 'harbor-prepare') {
        const issue = 'issue' in result ? result.issue : undefined;
        if (issue !== undefined && (typeof issue !== 'string' || !/^DEVICE_HARBOR_[A-Z0-9_]{1,64}$/.test(issue))) {
          throw benchmarkError('HARBOR_PREPARATION_RESULT_INVALID', 'invalid-input', 'Invalid Harbor preparation result.');
        }
        const reliability = 'reliability' in result ? result.reliability : undefined;
        const preparation: HarborPreparationResult = { kind: 'harbor-prepare', issue };
        if (reliability !== undefined) {
          if (!reliability || typeof reliability !== 'object' ||
            !('protocol' in reliability) || typeof reliability.protocol !== 'string' || reliability.protocol.length > 128 ||
            !('catalogVersion' in reliability) || typeof reliability.catalogVersion !== 'string' || reliability.catalogVersion.length > 128) {
            throw benchmarkError('HARBOR_PREPARATION_RESULT_INVALID', 'invalid-input', 'Invalid Harbor preparation result.');
          }
          preparation.reliability = { protocol: reliability.protocol, catalogVersion: reliability.catalogVersion };
        }
        return nativeBenchmark.completeHarborPreparation(owner, clientId, messageId, attempt, preparation);
      }
      const caseResult = parseHarborCaseResult(result);
      if (caseResult) {
        await nativeBenchmark.completeHarborCase(owner, clientId, messageId, attempt, caseResult);
        return { state: 'received' };
      }
      const jobResult = parseHarborJobResult(result);
      if (jobResult) return nativeBenchmark.completeHarborJob(owner, clientId, messageId, attempt, jobResult);
      return (await benchmarkDevice.complete(owner, clientId, messageId,
        { attempt, result: parseBenchmarkDeviceResult(result) })).state;
    },
    async stops(context, clientId, active) {
      return await nativeBenchmark.stopHarborJob(registeredDeviceOwner(context), clientId, active) ? [active] : [];
    },
  };
}
