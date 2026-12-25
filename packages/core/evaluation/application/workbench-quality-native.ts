import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { filesDigest } from '../../optimization/validation/skill-workspace-input';
import { qualityContext } from './workbench-quality-records';
import type { StaticRecord } from '../interfaces/internal/workbench-quality-records';
import type {
  RetiredRepairService, WorkbenchAsset, WorkbenchStaticOverview, WorkbenchStaticRun,
} from '../interfaces/workbench-evaluation-service';
import { workbenchError } from '../validation/workbench-evaluation-input';
import { scanWorkbenchStatic } from './workbench-static-check';
import { reviewWorkbenchStatic } from './workbench-static-review';
import type { WorkbenchStaticReviewModel } from '../interfaces/internal/workbench-static-check';
import type { NativeWorkbenchQualityOptions } from '../interfaces/internal/workbench-quality-native';

const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const missing = () => workbenchError('WORKBENCH_QUALITY_NOT_FOUND', 'The static evaluation was not found.', 'not-found');
const now = () => new Date().toISOString();

function staticRun(record: StaticRecord, reused: boolean): WorkbenchStaticRun {
  const evaluation = record.overview.evaluation!;
  const failed = evaluation.status === 'failed';
  return { kind: failed ? 'failed' : 'done', overview: record.overview, reused, task: { id: record.id + ':task',
    type: 'evaluation', status: failed ? 'failed' : 'completed', skillName: record.asset.name, version: record.asset.version,
    resultId: record.id, createdAt: record.createdAt, updatedAt: record.createdAt,
    errorCode: evaluation.errorCode, errorMessage: evaluation.errorMessage, errorId: evaluation.errorId } };
}

function overviewFor(record: StaticRecord | undefined, asset: WorkbenchAsset, contentHash: string): WorkbenchStaticOverview {
  if (!record) return { skillName: asset.name, version: asset.version, contentHash,
    gate: { state: 'not_started', highIssueCount: 0, message: '' }, evaluation: null };
  return record.contentHash === contentHash ? record.overview : { ...record.overview, contentHash,
    gate: { state: 'stale', highIssueCount: 0, message: 'The Skill content changed after this evaluation.' } };
}

export function createNativeWorkbenchQuality(options: NativeWorkbenchQualityOptions) {
  const { records } = options;
  async function filesFor(context: CallContext, asset: WorkbenchAsset) {
    if (asset.sessionId) throw missing();
    const snapshot = await options.getSkillVersion(context, asset.name, asset.version, true);
    if (!snapshot.fileContents) throw missing();
    return snapshot.fileContents;
  }

  async function latestScan(context: WorkspaceContext, asset: WorkbenchAsset) {
    const [entry] = await records.list(context, { kind: 'static', asset, limit: 1 });
    return entry?.kind === 'static' ? entry : undefined;
  }

  function fromError(error: unknown, context: WorkspaceContext): ApiError {
    const reported = options.reportError?.(error, context);
    if (reported) return reported;
    const fields = { error_id: randomUUID(), request_id: context.requestId };
    if (error instanceof ApplicationError) return { ...fields, code: error.definition.code,
      message: error.definition.safeMessage, retryable: error.definition.retryable };
    return { ...fields, code: 'WORKBENCH_STATIC_MODEL_FAILED', message: 'The static quality model review could not finish.', retryable: false };
  }

  const getRetiredRepair: RetiredRepairService['getRetiredRepair'] = async (input, id) => {
    const record = await records.getRetiredRepair(qualityContext(input), id);
    if (!record) throw workbenchError('WORKBENCH_QUALITY_NOT_FOUND', 'The retired repair was not found.', 'not-found');
    return { ...record, title: 'Static quality repair', iterations: [], messages: [{
      id: id + ':cancelled', role: 'agent',
      content: 'The upgrade cancelled this repair. Check the Skill files, then diagnose a case or trace and open Skill Optimization from the report.',
    }] };
  };

  return {
    getRetiredRepair,
    async getStaticEvaluation(input: CallContext, asset: WorkbenchAsset) {
      const context = qualityContext(input);
      const files = await filesFor(context, asset);
      return overviewFor(await latestScan(context, asset), asset, filesDigest(files));
    },
    async runStaticEvaluation(input: CallContext, asset: WorkbenchAsset, force: boolean, key: string): Promise<WorkbenchStaticRun> {
      const context = qualityContext(input);
      const files = await filesFor(context, asset);
      const hash = filesDigest(files);
      const fingerprint = digest([asset, force, hash]);
      const receipt = await records.findOperation(context, 'static', key, fingerprint);
      if (receipt?.kind === 'static') return staticRun(receipt, true);
      const start = Date.now();
      const scan = scanWorkbenchStatic(files);
      let model: WorkbenchStaticReviewModel | undefined;
      let review: Awaited<ReturnType<typeof reviewWorkbenchStatic>> | undefined;
      let failure: ApiError | undefined;
      const reportFailure = (error: unknown) => {
        context.signal?.throwIfAborted();
        return fromError(error instanceof ApplicationError ? error :
          workbenchError('WORKBENCH_STATIC_MODEL_FAILED', 'The static quality model review could not finish.', 'upstream-failure'), context);
      };
      try { model = await options.staticReviewModel(context); } catch (error) { failure = reportFailure(error); }
      if (!failure) {
        const previous = force ? undefined : await latestScan(context, asset);
        if (previous?.contentHash === hash && previous.modelRevision === model?.revision &&
            previous.overview.evaluation?.status === 'completed' && (!model || previous.overview.evaluation.scores.maximum === 5)) {
          const saved = await records.save(context, previous, key, fingerprint);
          if (saved.record.kind !== 'static') throw missing();
          return staticRun(saved.record, true);
        }
        if (model) {
          try { review = await reviewWorkbenchStatic(context, model, files, scan); }
          catch (error) { failure = reportFailure(error); }
        }
      }
      const id = 'wb-native-static-' + digest([asset, hash, key]);
      const time = now();
      const issues = review?.issues ?? scan.issues;
      const highIssueCount = issues.filter(item => item.severity === 'high').length;
      const overview: WorkbenchStaticOverview = { skillName: asset.name, version: asset.version, contentHash: hash,
        gate: { state: failure ? 'failed' : highIssueCount ? 'blocked' : 'passed', highIssueCount,
          message: failure?.message ?? (highIssueCount ? 'Blocking findings remain in this Skill snapshot.' : 'The Skill snapshot passed the static checks.') },
        evaluation: { id, status: failure ? 'failed' : 'completed', ranAt: time, durationMs: Date.now() - start,
          ...(failure && { errorCode: failure.code, errorMessage: failure.message, errorId: failure.error_id }),
          scores: review ? { scores: review.scores, comments: review.comments, maximum: 5 }
            : failure ? {} : { scores: scan.scores, maximum: 100 }, issues } };
      const stored = await records.save(context, { kind: 'static', id, asset, createdAt: time, contentHash: hash,
        modelRevision: model?.revision, overview, issues }, key, fingerprint);
      if (stored.record.kind !== 'static') throw missing();
      return staticRun(stored.record, stored.reused);
    },
  };
}
