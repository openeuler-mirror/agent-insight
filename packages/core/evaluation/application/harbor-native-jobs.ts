import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { deviceBenchmarkKind, type BenchmarkDeviceCommand, type HarborJobInput, type HarborJobProgress, type HarborJobResult } from '../../foundation/device-protocol/benchmark-execution';
import type { DeviceSocketState } from '../../foundation/device-protocol/schemas/socket';
import type { ArtifactStore } from '../../foundation/storage';
import { harborAdapterAgent, harborTaskSnapshot, type HarborBenchmark } from '../interfaces/harbor-benchmark';
import { benchmarkError } from '../validation/benchmark-input';
import { settledBenchmarkCase } from './benchmark';
import { recordHarborScoringStart, staleBenchmarkAttempt } from './benchmark-native-callbacks';
import { harborExecutionExpires,
  type BenchmarkCaseLocator, type HarborJob, type NativeBenchmarkCase, type NativeBenchmarkExperiment, type NativeBenchmarkRecords,
} from '../interfaces/internal/benchmark-native-records';
import { runWithHarborLease } from './harbor-work-lease';

interface CaseReplacement {
  anchorId: string;
  runs: ReadonlySet<string>;
  cases: NativeBenchmarkCase[];
}

type CaseRemoval =
  | { deleted: true; experimentDeleted: boolean }
  | { anchorId: string; cases: NativeBenchmarkCase[]; record: NativeBenchmarkExperiment; taskMaxExtractedBytes?: number };

export function createHarborJobs(records: NativeBenchmarkRecords, artifacts: ArtifactStore, harbor: HarborBenchmark | undefined,
  token: (projectId: string, runId: string) => string, now: () => number, deliveryLeaseMs: number, executionLeaseMs: number,
  runRows: (record: NativeBenchmarkExperiment) => NativeBenchmarkCase[]) {
  const missing = () => benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'Benchmark resource not found.');
  const state = (job: HarborJob): DeviceSocketState =>
    job.finish ? job.finish === 'succeeded' ? 'processed' : 'failed' : 'received';

  async function prepare(context: WorkspaceContext, record: NativeBenchmarkExperiment, rows: NativeBenchmarkCase[], id: string,
    taskMaxExtractedBytes?: number) {
    if (record.experiment.plan.adapterKey !== 'harbor') return rows;
    if (!harbor) throw benchmarkError('HARBOR_UNAVAILABLE', 'unavailable', 'Configure the Harbor Benchmark runtime.');
    const plan = record.experiment.plan;
    const ref = plan.agentSkill;
    const binding = record.pinnedAgentSkill;
    const matches = ref && binding && ('groups' in binding
      ? ref.groups && (['control', 'skill'] as const).every(group => {
          const snapshot = binding.groups[group];
          return snapshot === null ? ref.groups![group] === null :
            snapshot.name === ref.name && snapshot.version === ref.groups![group];
        })
      : !ref.groups && binding.name === ref.name && binding.version === ref.version);
    if ((ref || binding) && (!matches || rows.some(row => !row.result.skillGroup))) {
      throw benchmarkError('BENCHMARK_AGENT_SKILL_INVALID', 'invalid-content', 'Missing frozen Benchmark Skill.');
    }
    const sources = new Map(record.manifest.cases.map(item => [item.id, item.evaluationPayload]));
    const agent = harborAdapterAgent(plan.platform, plan.agent);
    const cases = rows.map(row => {
      const snapshot = harborTaskSnapshot(sources.get(row.datasetCaseId ?? row.result.caseId) ?? null);
      if (!snapshot) throw benchmarkError('HARBOR_SNAPSHOT_INVALID', 'invalid-content', 'The Harbor Task snapshot is invalid.');
      return {
        ...snapshot,
        runId: row.result.execution.runId,
        agent,
        model: plan.model,
        ...(row.result.skillGroup && { skillGroup: row.result.skillGroup }),
        ...(row.reliability && { reliability: row.reliability }),
      };
    });
    const runIds = cases.map(item => item.runId);
    const { artifact, timeoutSeconds, taskMaxExtractedBytes: extractionLimit } = await harbor.bundle(context, cases, {
      ...(record.pinnedAgentSkill && { agentSkill: record.pinnedAgentSkill }),
      concurrency: plan.concurrency, timeoutSeconds: plan.timeoutSeconds, taskMaxExtractedBytes,
    });
    for (const row of rows) row.harborAnchorId = runIds[0];
    rows[0].harborJob = { id, bundle: artifact, runIds, timeoutSeconds,
      deferredTrace: true,
      ...(plan.reliability && { reliability: true as const }),
      selection: { agent: plan.agent, model: plan.model, platform: plan.platform },
      ...(extractionLimit !== undefined && { taskMaxExtractedBytes: extractionLimit }) };
    return rows;
  }

  async function claim(context: WorkspaceContext, clientId: string, parallel: boolean): Promise<BenchmarkDeviceCommand | null> {
    if (!harbor) return null;
    const sent = await records.claimExecution(context, clientId, 'harbor', now(), (row, record, locator, current) => {
      const job = row.harborJob;
      const previous = row.deviceDelivery;
      if (!job || job.finish || record.cancelled || previous?.acknowledgedAt !== undefined ||
        row.result.runStatus !== 'pending' && (row.result.runStatus !== 'dispatching' || row.availableAt > current)) return;
      const input: HarborJobInput = { kind: 'harbor-job', jobId: job.id, runIds: job.runIds,
        bundle: { digest: job.bundle.digest, sizeBytes: job.bundle.sizeBytes }, timeoutSeconds: job.timeoutSeconds,
        callbackToken: token(context.projectId, locator.id), ...(job.selection && { selection: job.selection }),
        ...(job.deferredTrace && { deferredTrace: true }),
        ...((job.reliability || record.experiment.plan.reliability) && { reliability: true }) };
      const bytes = Buffer.from(JSON.stringify(input));
      const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      if (previous && previous.digest !== digest) throw staleBenchmarkAttempt();
      const attempt = (previous?.attempt ?? 0) + 1;
      row.deviceDelivery = { attempt, digest };
      row.availableAt = current + deliveryLeaseMs;
      row.result.runStatus = 'dispatching';
      return { attempt, bytes, input, correlationId: locator.experimentId, messageId: locator.id };
    }, parallel);
    if (!sent) return null;
    const { bytes, ...command } = sent;
    async function* content() { yield bytes; }
    return { ...command, type: deviceBenchmarkKind, version: '1', payload: await artifacts.put(context, content()) };
  }

  // The anchor can finish its Trial before the job. Its execution deadline stays in place for the other Trials.
  function extend(rows: NativeBenchmarkCase[], anchor: NativeBenchmarkCase, current: number, deadline: number) {
    const leaseExpiresAt = Math.min(current + executionLeaseMs, deadline);
    for (const row of rows) {
      if (row.harborAnchorId !== anchor.result.execution.runId || !row.deviceDelivery) continue;
      if (!row.executionReceipt || row === anchor) row.deviceDelivery.leaseExpiresAt = leaseExpiresAt;
    }
  }

  async function acknowledge(locator: BenchmarkCaseLocator, attempt: number, digest: string) {
    return records.changeExperiment(locator.context, locator.experimentId, (record, rows, current) => {
      const anchor = rows.find(row => row.result.execution.runId === locator.id);
      const job = anchor?.harborJob;
      const delivery = anchor?.deviceDelivery;
      if (!job || !delivery || delivery.attempt !== attempt || delivery.digest !== digest) throw staleBenchmarkAttempt();
      if (job.finish === 'cancelled' && delivery.acknowledgedAt !== undefined && !job.stopConfirmed) {
        // Reattach the command so the socket can send CANCEL before replying to the ACK.
        return { value: 'received' as const };
      }
      if (record.cancelled || job.finish) return { value: record.cancelled ? 'failed' as const : state(job) };
      if (delivery.acknowledgedAt === undefined) {
        if (anchor.availableAt <= current) throw staleBenchmarkAttempt();
        const deadline = Math.min(current + job.timeoutSeconds * 1000, job.recoveryDeadline ?? Infinity);
        if (deadline <= current) {
          job.finish = 'failed';
          for (const row of unfinished(locator, rows)) failInterrupted(row, current);
          return { value: 'failed' as const };
        }
        for (const row of rows) {
          if (row.harborAnchorId !== locator.id) continue;
          row.deviceDelivery = { ...delivery, acknowledgedAt: current };
          row.result.runStatus = 'running_agent';
          row.result.trialStarted ??= false;
          row.executionDeadline = row.availableAt = deadline;
        }
      } else if (harborExecutionExpires(anchor) <= current) throw staleBenchmarkAttempt();
      extend(rows, anchor, current, anchor.executionDeadline!);
      return { value: 'received' as const };
    });
  }

  async function renew(locator: BenchmarkCaseLocator, attempt: number) {
    await records.changeExperiment(locator.context, locator.experimentId, (record, rows, current) => {
      const anchor = rows.find(row => row.result.execution.runId === locator.id);
      const job = anchor?.harborJob;
      const delivery = anchor?.deviceDelivery;
      if (job && !job.finish && !record.cancelled && delivery?.attempt === attempt &&
        delivery.acknowledgedAt !== undefined && harborExecutionExpires(anchor) > current) {
        extend(rows, anchor, current, anchor.executionDeadline!);
      }
      return { value: undefined };
    });
  }

  async function progress(locator: BenchmarkCaseLocator, attempt: number, input: HarborJobProgress) {
    return records.changeExperiment(locator.context, locator.experimentId, (record, rows, current) => {
      const anchor = rows.find(row => row.result.execution.runId === locator.id);
      const job = anchor?.harborJob;
      const delivery = anchor?.deviceDelivery;
      if (!job || job.finish || record.cancelled || delivery?.attempt !== attempt ||
        delivery.acknowledgedAt === undefined || harborExecutionExpires(anchor) <= current) throw staleBenchmarkAttempt();

      const received = rows.filter(row => row.harborAnchorId === locator.id && row.executionReceipt).length;
      if (input.completedTrials > received) {
        throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'The reported progress exceeds the received Harbor Trial results.');
      }
      const expected = new Set(job.runIds);
      const scoring = new Map(Object.entries(input.scoringStartedAtByRunId ?? {}));
      if ([...scoring.keys()].some(id => !expected.has(id))) {
        throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'The reported Trial does not belong to this Harbor Job.');
      }
      const progress = job.progress ??= { startedAt: current, completedTrials: 0 };
      progress.completedTrials = Math.max(progress.completedTrials, input.completedTrials);
      if (input.startedRunIds) {
        const started = new Set(input.startedRunIds);
        if (input.startedRunIds.length !== started.size || input.startedRunIds.some(id => !expected.has(id))) {
          throw benchmarkError('HARBOR_JOB_PROGRESS_INVALID', 'invalid-input', 'The reported Trial does not belong to this Harbor Job.');
        }
        for (const row of rows) {
          const runId = row.result.execution.runId;
          if (row.harborAnchorId !== locator.id || row.superseded || row.result.trialStarted) continue;
          if (!started.has(runId)) {
            if (!row.executionReceipt) row.result.trialStarted ??= false;
            continue;
          }
          row.result.trialStarted = true;
          const timing = row.result.timing;
          const latest = timing?.stageStartedAt ?? current;
          const reported = input.startedAtByRunId?.[runId];
          const startedAt = Math.min(latest, row.result.scoringStartedAt ?? latest,
            Math.max(delivery.acknowledgedAt, reported ?? timing?.startedAt ?? current));
          if (timing) timing.startedAt = startedAt;
          else row.result.timing = { startedAt, stageStartedAt: startedAt };
        }
      }
      if (scoring.size) {
        for (const row of rows) {
          const reported = scoring.get(row.result.execution.runId);
          if (reported === undefined || row.harborAnchorId !== locator.id || row.superseded || row.result.runStatus === 'cancelled' ||
              (!row.executionReceipt && row.result.runStatus !== 'running_agent')) continue;
          recordHarborScoringStart(row, reported, current);
        }
      }
      extend(rows, anchor, current, anchor.executionDeadline!);
      return { value: 'received' as const };
    });
  }

  async function complete(locator: BenchmarkCaseLocator, attempt: number, result: HarborJobResult) {
    return records.changeExperiment(locator.context, locator.experimentId, (record, rows, current) => {
      const anchor = rows.find(row => row.result.execution.runId === locator.id);
      const job = anchor?.harborJob;
      if (!job || anchor.deviceDelivery?.attempt !== attempt || anchor.deviceDelivery.acknowledgedAt === undefined) throw staleBenchmarkAttempt();
      if (job.finish) {
        if (job.finish === 'cancelled' && result.status !== 'interrupted') job.stopConfirmed = true;
        return { value: state(job) };
      }
      if (result.status === 'interrupted' && !record.cancelled) {
        for (const row of rows) {
          if (row.harborAnchorId === locator.id && row.deviceDelivery && (!row.executionReceipt || row === anchor)) {
            row.deviceDelivery.leaseExpiresAt = Math.min(row.deviceDelivery.leaseExpiresAt ?? current, current);
          }
        }
        return { value: 'failed' as const };
      }
      if (!record.cancelled && harborExecutionExpires(anchor) <= current) throw staleBenchmarkAttempt();
      job.finish = record.cancelled || result.status === 'interrupted' ? 'cancelled' : result.status;
      for (const row of rows) {
        if (row.harborAnchorId !== locator.id || row.executionReceipt || settledBenchmarkCase(row.result)) continue;
        row.result.runStatus = job.finish === 'cancelled' ? 'cancelled' : 'execution_failed';
        if (row.result.timing) row.result.timing.finishedAt = current;
        row.result.failure = result.issue ? { code: result.issue, message: 'The Harbor execution device could not start the Job.' }
          : { code: 'HARBOR_TRIAL_RESULT_MISSING', message: 'The Harbor Job ended without receiving the Trial result.' };
      }
      return { value: state(job) };
    });
  }

  async function bundle(locator: BenchmarkCaseLocator) {
    const ref = await records.changeCase(locator, (anchor, current) => {
      if (!anchor.harborJob || anchor.harborJob.finish || anchor.deviceDelivery?.acknowledgedAt === undefined ||
          harborExecutionExpires(anchor) <= current) throw missing();
      return anchor.harborJob.bundle;
    });
    return { sizeBytes: ref.sizeBytes, content: await artifacts.read(locator.context, ref) };
  }

  function unfinished(locator: BenchmarkCaseLocator, rows: NativeBenchmarkCase[]) {
    return rows.filter(row => row.harborAnchorId === locator.id && !row.executionReceipt && !settledBenchmarkCase(row.result));
  }

  function retire(row: NativeBenchmarkCase, at: number) {
    row.superseded = true;
    if (!settledBenchmarkCase(row.result)) {
      row.result.cancelledFrom = row.result.runStatus;
      row.result.runStatus = 'cancelled';
      if (row.result.timing) row.result.timing.finishedAt = at;
      if (row.result.evaluation) row.result.evaluation.status = 'cancelled';
    }
    if (row.additionalEvaluation?.state === 'pending') {
      row.additionalEvaluation.state = 'cancelled';
      row.additionalEvaluation.finishedAt = at;
      row.additionalEvaluation.ticket = undefined;
    }
  }

  async function removeCase(context: WorkspaceContext, id: string, caseId: string) {
    let replacement: CaseReplacement | undefined;
    for (;;) {
      context.signal?.throwIfAborted();
      const result = await records.changeExperiment<CaseRemoval>(context, id, (record, rows, current) => {
        const { plan } = record.experiment;
        if (plan.adapterKey !== 'harbor') throw missing();
        if (plan.agentSkill?.compare) {
          throw benchmarkError('HARBOR_SKILL_CASE_DELETE_UNSUPPORTED', 'conflict', 'Paired Skill runs cannot be deleted individually.');
        }
        if (plan.reliability) {
          throw benchmarkError('HARBOR_RELIABILITY_CASE_DELETE_UNSUPPORTED', 'conflict', 'Reliability evaluation slots cannot be deleted individually.');
        }
        if (!record.manifest.cases.some(item => item.id === caseId)) throw missing();
        const result = { deleted: true as const, experimentDeleted: Boolean(record.deletedAt) };
        if (!plan.caseIds.includes(caseId)) return { value: result };

        const selected = rows.find(row => row.result.caseId === caseId && !row.superseded);
        const anchor = selected?.harborAnchorId && rows.find(row => row.result.execution.runId === selected.harborAnchorId);
        const job = anchor && anchor.harborJob;
        const stopJob = job && !job.finish && selected && !selected.executionReceipt && !settledBenchmarkCase(selected.result);
        let added: NativeBenchmarkCase[] | undefined;
        if (stopJob && anchor && job) {
          const anchorId = anchor.result.execution.runId;
          const remaining = rows.filter(row => row.harborAnchorId === anchorId && row !== selected &&
            !row.superseded && !row.executionReceipt && !settledBenchmarkCase(row.result));
          if (remaining.length) {
            // Build the replacement outside the transaction. A new receipt or another deletion changes the remaining runs.
            const prepared = replacement;
            if (prepared?.anchorId !== anchorId || prepared.runs.size !== remaining.length ||
                remaining.some(row => !prepared.runs.has(row.result.execution.runId))) {
              return { value: { anchorId, cases: remaining, record, taskMaxExtractedBytes: job.taskMaxExtractedBytes } };
            }
            added = prepared.cases;
            const nextJob = added[0].harborJob!;
            nextJob.recoveryCount = job.recoveryCount;
            nextJob.recoveryDeadline = anchor.executionDeadline ?? job.recoveryDeadline;
            for (const row of remaining) retire(row, current);
          }
          job.finish = 'cancelled';
          job.recovery = undefined;
        }
        if (selected) retire(selected, current);
        plan.caseIds = plan.caseIds.filter(value => value !== caseId);
        if (!plan.caseIds.length) {
          record.deletedAt = new Date(current).toISOString();
          record.cancelled = true;
          result.experimentDeleted = true;
        }
        return { value: result, added };
      });
      if ('deleted' in result) return result;
      const remainingIds = new Set(result.cases.map(row => row.result.caseId));
      const fresh = runRows(result.record).filter(row => remainingIds.has(row.result.caseId));
      replacement = {
        anchorId: result.anchorId,
        runs: new Set(result.cases.map(row => row.result.execution.runId)),
        cases: await prepare(context, result.record, fresh, 'benchmark-job-' + randomUUID(), result.taskMaxExtractedBytes),
      };
    }
  }

  async function recover(context: WorkspaceContext) {
    if (!harbor) return false;
    const locator = await records.dueHarbor(context.projectId);
    if (!locator) return false;
    const ticket = randomUUID();
    const change = <T>(update: (record: NativeBenchmarkExperiment, rows: NativeBenchmarkCase[], current: number) =>
      { value: T; added?: NativeBenchmarkCase[] }) => records.changeExperiment(locator.context, locator.experimentId, update);
    const claimed = await change((record, rows, current) => {
      const anchor = rows.find(row => row.result.execution.runId === locator.id);
      const job = anchor?.harborJob;
      if (!job || job.finish || (job.recovery?.expiresAt ?? harborExecutionExpires(anchor)) > current) return { value: undefined };
      const pending = unfinished(locator, rows);
      if (!pending.length || record.cancelled || job.recoveryCount || (anchor.executionDeadline ?? 0) <= current) {
        job.finish = record.cancelled ? 'cancelled' : 'failed';
        job.recovery = undefined;
        for (const row of pending) failInterrupted(row, current);
        return { value: undefined };
      }
      job.recovery = { ticket, expiresAt: current + executionLeaseMs };
      return { value: { record, jobId: job.id, deadline: anchor.executionDeadline!, taskMaxExtractedBytes: job.taskMaxExtractedBytes ?? 8 * 1024 ** 2,
        caseIds: new Set(pending.map(row => row.result.caseId)) } };
    });
    if (!claimed) return false;

    function owns(job: HarborJob | undefined, at: number) {
      return job?.recovery?.ticket === ticket && job.recovery.expiresAt > at && !job.finish;
    }
    try {
      await runWithHarborLease(executionLeaseMs, context.signal, () => change((record, rows, current) => {
        const job = rows.find(row => row.result.execution.runId === locator.id)?.harborJob;
        if (!job || record.cancelled || !owns(job, current)) return { value: false };
        job.recovery!.expiresAt = current + executionLeaseMs;
        return { value: true };
      }), async signal => {
        const fresh = runRows(claimed.record).filter(row => claimed.caseIds.has(row.result.caseId));
        const added = await prepare({ ...locator.context, signal }, claimed.record, fresh, claimed.jobId, claimed.taskMaxExtractedBytes);
        signal.throwIfAborted();
        await change((record, rows, current) => {
          const job = rows.find(row => row.result.execution.runId === locator.id)?.harborJob;
          if (!job || record.cancelled || !owns(job, current)) return { value: undefined };
          job.finish = 'failed';
          job.recovery = undefined;
          for (const row of unfinished(locator, rows)) {
            failInterrupted(row, current);
            if (claimed.deadline > current) row.superseded = true;
          }
          if (claimed.deadline <= current) return { value: undefined };
          added[0].harborJob!.recoveryCount = (job.recoveryCount ?? 0) + 1;
          added[0].harborJob!.recoveryDeadline = claimed.deadline;
          return { value: undefined, added };
        });
      });
    } catch (error) {
      if (!context.signal?.aborted) throw error;
    }
    return true;
  }

  function failInterrupted(row: NativeBenchmarkCase, at: number) {
    row.result.runStatus = 'execution_failed';
    if (row.result.timing) row.result.timing.finishedAt = at;
    row.result.failure = { code: 'BENCHMARK_DEVICE_TIMEOUT', message: 'The Harbor execution lease expired before the Trial result was received.' };
  }

  return { prepare, claim, acknowledge, renew, progress, complete, bundle, recover, removeCase };
}
