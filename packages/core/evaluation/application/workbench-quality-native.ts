import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { archiveZip } from '../../foundation/common/archives/zip';
import { filesDigest, skillFiles, skillName } from '../../optimization/validation/skill-workspace-input';
import type { SkillFiles } from '../../optimization/interfaces/skill-optimization-service';
import { qualityContext } from './workbench-quality-records';
import type { RepairRecord, StaticRecord } from '../interfaces/internal/workbench-quality-records';
import type {
  WorkbenchAsset, WorkbenchRepairCandidate, WorkbenchRepairPlan, WorkbenchRepairSession,
  WorkbenchRepairSessionSummary, WorkbenchStaticOverview, WorkbenchStaticRun, WorkbenchTask,
} from '../interfaces/workbench-evaluation-service';
import { workbenchError } from '../validation/workbench-evaluation-input';
import { scanWorkbenchStatic } from './workbench-static-check';
import { reviewWorkbenchStatic } from './workbench-static-review';
import type { WorkbenchStaticReviewModel } from '../interfaces/internal/workbench-static-check';
import type { NativeWorkbenchQualityOptions } from '../interfaces/internal/workbench-quality-native';

export const nativeWorkbenchRepairPrefix = 'wb-native-repair-';

const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const missing = () => workbenchError('WORKBENCH_QUALITY_NOT_FOUND', 'The workbench evaluation or repair was not found.', 'not-found');
const conflict = (message: string) => workbenchError('WORKBENCH_QUALITY_CONFLICT', message, 'conflict');
const invalidDraft = () => workbenchError('WORKBENCH_REPAIR_INVALID_MODEL_DRAFT', 'The model returned an invalid repair draft.', 'upstream-failure');
const now = () => new Date().toISOString();
const active = (status: RepairRecord['status']) => status === 'queued' || status === 'running';

function average(scores: RepairRecord['sourceScores']) {
  return (scores.structure + scores.security) / 2;
}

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

function repairTask(record: RepairRecord): WorkbenchTask {
  const status = active(record.status) ? 'running' : record.status === 'optimization_failed' ? 'failed' :
    record.status === 'optimization_cancelled' ? 'cancelled' : 'completed';
  return { id: record.id + ':task', repairProgress: record.progress, resultId: record.id, targetRef: record.evaluationId, type: 'optimization', status, skillName: record.asset.name,
    version: record.asset.version, createdAt: record.createdAt, updatedAt: record.updatedAt,
    ...(record.error && { errorCode: record.error.code, errorMessage: record.error.message, errorId: record.error.error_id }) };
}

function summary(record: RepairRecord): WorkbenchRepairSessionSummary {
  return { id: record.id, title: 'Static quality repair', skillName: record.asset.name, baseVersion: record.asset.version,
    updatedAt: record.updatedAt };
}

function repairCandidate(record: RepairRecord): WorkbenchRepairCandidate {
  const status = active(record.status) ? 'optimizing' : record.status === 'publishing' ? 'retest_passed' : record.status;
  return { id: record.id, createdAt: record.createdAt, baseVersion: record.asset.version, candidateVersionLabel: 'v' + record.asset.version + '-repair',
    status, publishedVersion: record.publishedVersion, hasRetestableSource: true, error: record.error, retest: record.retest,
    summary: record.candidate?.summary ?? 'Repair of the recorded static findings.',
    ...(record.candidate && { diff: Object.entries(record.candidate.files).filter(([file, after]) => record.baselineFiles[file] !== after)
      .map(([file, after]) => ({ path: file, before: record.baselineFiles[file], after })) }) };
}

function draftFrom(updated: SkillFiles, label: string, record: RepairRecord, declaredName: string): NonNullable<RepairRecord['candidate']> {
  if (filesDigest(updated) === record.contentHash || scanWorkbenchStatic({ 'SKILL.md': label }).redacted.size) throw invalidDraft();
  const draftScan = scanWorkbenchStatic(updated);
  if (draftScan.redacted.size || draftScan.declaredName !== declaredName) throw invalidDraft();
  const ruleKey = (issue: RepairRecord['issues'][number]) => JSON.stringify([issue.id.split(':')[0], issue.path]);
  const findings = new Set(draftScan.issues.map(ruleKey));
  return { files: updated, summary: label.trim(),
    resolvedIssueIds: record.issues.filter(issue => issue.source !== 'model' && !findings.has(ruleKey(issue))).map(issue => issue.id) };
}

export function createNativeWorkbenchQuality(options: NativeWorkbenchQualityOptions) {
  const { records } = options;
  const leaseMs = options.leaseMs ?? 30_000;
  async function filesFor(context: CallContext, asset: WorkbenchAsset) {
    if (asset.sessionId) {
      const session = await options.getSession(context, asset.sessionId);
      if (session.skillName !== asset.name || session.workVersion !== asset.version) throw missing();
      return session.files;
    }
    const snapshot = await options.getSkillVersion(context, asset.name, asset.version, true);
    if (!snapshot.fileContents) throw missing();
    return snapshot.fileContents;
  }

  async function latestScan(context: WorkspaceContext, asset: WorkbenchAsset) {
    const [entry] = await records.list(context, { kind: 'static', asset, sessionId: asset.sessionId ?? '', limit: 1 });
    return entry?.kind === 'static' ? entry : undefined;
  }

  async function repairs(context: CallContext, query: { asset?: Omit<WorkbenchAsset, 'sessionId'>; sessionId?: string; limit?: number }) {
    return (await records.list(qualityContext(context), { ...query, kind: 'repair', limit: query.limit ?? 50 }))
      .filter(row => row.kind === 'repair');
  }

  async function currentRepair(context: CallContext, sessionId: string) {
    const session = await options.getSession(context, sessionId);
    if (!session.skillName || session.workVersion === null) return;
    const [record] = await repairs(context, { sessionId, asset: { name: session.skillName, version: session.workVersion }, limit: 1 });
    if (record?.contentHash === filesDigest(session.files)) return record;
  }

  async function repairById(context: CallContext, id: string, name?: string) {
    const record = await records.get(qualityContext(context), id);
    if (record.kind !== 'repair' || name !== undefined && record.asset.name !== name) throw missing();
    return record;
  }

  function fromError(error: unknown, context: WorkspaceContext): ApiError {
    const reported = options.reportError?.(error, context);
    if (reported) return reported;
    const fields = { error_id: randomUUID(), request_id: context.requestId };
    if (error instanceof ApplicationError) return { ...fields, code: error.definition.code,
      message: error.definition.safeMessage, retryable: error.definition.retryable };
    return { ...fields, code: 'WORKBENCH_REPAIR_FAILED', message: 'The repair could not be generated.', retryable: false };
  }

  return {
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
    async repairStaticQuality(input: CallContext, sessionId: string, evaluationId: string, key: string) {
      const context = qualityContext(input);
      const session = await options.getSession(context, sessionId);
      const evaluation = await records.get(context, evaluationId);
      if (evaluation.kind !== 'static' || session.skillName !== evaluation.asset.name || session.workVersion !== evaluation.asset.version ||
          evaluation.asset.sessionId && evaluation.asset.sessionId !== sessionId) throw missing();
      if (evaluation.overview.gate.state !== 'blocked') throw conflict('A blocked static evaluation is required before AI repair.');
      if (evaluation.contentHash !== filesDigest(session.files)) throw conflict('The Skill content changed. Run static evaluation again.');
      const time = now();
      const id = nativeWorkbenchRepairPrefix + digest([sessionId, evaluationId]);
      const issues = evaluation.issues.filter(issue => issue.severity === 'high');
      const scores = evaluation.overview.evaluation?.scores.scores;
      if (!scores || !Number.isFinite(scores.structure) || !Number.isFinite(scores.security)) {
        throw conflict('Run static evaluation again to create a complete source score.');
      }
      const sourceModel = evaluation.modelRevision && evaluation.overview.evaluation?.scores.maximum === 5
        ? { revision: evaluation.modelRevision, scores } : undefined;
      const sourceScores = sourceModel ? scanWorkbenchStatic(session.files).scores
        : { structure: scores.structure, security: scores.security };
      const saved = await records.save(context, { kind: 'repair', id, asset: { ...evaluation.asset, sessionId }, evaluationId,
        status: 'queued', createdAt: time, updatedAt: time, contentHash: evaluation.contentHash, issues,
        sourceScores, sourceModel, baselineFiles: session.files },
      key, digest([sessionId, evaluationId, evaluation.contentHash]));
      if (saved.record.kind !== 'repair') throw missing();
      const task = repairTask(saved.record);
      return { optSessionId: saved.record.id, session: { ...session, tasks: [...session.tasks.filter(item => item.id !== task.id), task],
        stage: active(saved.record.status) ? 'busy' as const : session.stage }, task, reused: saved.reused };
    },
    async repairStatus(context: CallContext, sessionId: string) {
      const record = await currentRepair(context, sessionId);
      return record ? { repairSessionId: record.id, task: repairTask(record) } : undefined;
    },
    async getSessionRepair(context: CallContext, sessionId: string) {
      const record = await currentRepair(context, sessionId);
      if (!record) throw missing();
      return { id: record.id };
    },
    async cancelRepair(context: CallContext, sessionId: string, taskId: string) {
      const [record] = (await repairs(context, { sessionId })).filter(row => taskId === row.id + ':task');
      if (!record) return;
      const cancelled = await records.change(qualityContext(context), record.id, prior =>
        active(prior.status) ? { ...prior, status: 'optimization_cancelled', updatedAt: now() } : prior);
      const status: 'failed' | 'cancelled' | 'done' = cancelled.status === 'optimization_failed' ? 'failed' :
        cancelled.status === 'optimization_cancelled' ? 'cancelled' : 'done';
      return { kind: 'settled' as const, status };
    },
    async listRepairSessions(context: CallContext, name: string, baseVersion: number) {
      return (await repairs(context, { asset: { name: skillName(name), version: baseVersion } })).map(summary);
    },
    async getRepairSession(context: CallContext, id: string): Promise<WorkbenchRepairSession> {
      const record = await repairById(context, id);
      return { ...summary(record), messages: [
        { id: id + ':request', role: 'user', content: record.issues.map(item => item.summary).join('\n') },
        ...(record.candidate ? [{ id: id + ':candidate', role: 'agent' as const, content: record.candidate.summary }] : []),
        ...(record.error ? [{ id: id + ':failure', role: 'agent' as const,
          content: [record.error.code, record.error.message, record.error.error_id].filter(Boolean).join(' · ') }] : []),
      ], iterations: record.candidate ? [{ draftNumber: 1, ...record.candidate }] : [] };
    },
    async getRepairPlan(context: CallContext, id: string): Promise<WorkbenchRepairPlan> {
      const record = await repairById(context, id);
      return { id: id + ':plan', status: record.candidate ? 'applied' : active(record.status) ? 'running' : 'failed',
        items: record.issues.map((issue, index) => ({ id: issue.id, rank: index + 1, title: issue.summary,
          rationale: issue.suggestedFix ?? '', targetFile: issue.path, route: 'core',
          status: record.candidate?.resolvedIssueIds.includes(issue.id) ? 'applied' : 'pending' })) };
    },
    async downloadRepairCandidate(context: CallContext, name: string, version: number, id: string) {
      const record = await repairById(context, id, name);
      if (!record.candidate || record.asset.version !== version ||
          !['pending_retest', 'retest_passed', 'retest_failed'].includes(record.status)) throw missing();
      return archiveZip(skillFiles(record.candidate.files));
    },
    async listRepairCandidates(context: CallContext, asset: WorkbenchAsset) {
      return (await repairs(context, { asset: { name: skillName(asset.name), version: asset.version },
        sessionId: asset.sessionId })).map(repairCandidate);
    },
    async getRepairPoints(context: CallContext, name: string, version: number) {
      const record = await latestScan(qualityContext(context), { name: skillName(name), version });
      return (record?.issues ?? []).filter(issue => issue.severity === 'high')
        .map(issue => ({ ...issue, category: issue.dimension, improvementSuggestion: issue.suggestedFix }));
    },
    async retestRepairCandidate(input: CallContext, name: string, id: string) {
      const context = qualityContext(input);
      const prior = await repairById(context, id, name);
      if (prior.retest && ['retest_failed', 'retest_passed', 'publishing', 'published'].includes(prior.status)) return prior.retest;
      if (prior.status !== 'pending_retest' || !prior.candidate) throw conflict('Wait for the repair draft before running the retest.');
      const check = scanWorkbenchStatic(prior.candidate.files);
      let review: Awaited<ReturnType<typeof reviewWorkbenchStatic>> | undefined;
      if (prior.sourceModel) {
        const model = await options.staticReviewModel(context, 'skill-retest');
        if (!model || model.revision !== prior.sourceModel.revision) {
          throw conflict('The model configuration changed. Start a new static evaluation before retesting a repair.');
        }
        review = await reviewWorkbenchStatic(context, model, prior.candidate.files, check);
      }
      const entry = await records.change(context, id, record => {
        if (record.asset.name !== name) throw missing();
        if (record.retest && ['retest_failed', 'retest_passed', 'publishing', 'published'].includes(record.status)) return record;
        if (record.status !== 'pending_retest' || !record.candidate) throw conflict('Wait for the repair draft before running the retest.');
        if (filesDigest(record.candidate.files) !== filesDigest(prior.candidate!.files)) throw conflict('The repair draft changed.');
        const sourceModel = record.sourceModel;
        const candidateScores = review?.scores;
        const modelScore = (scores: Record<string, number>) => {
          const values = Object.values(scores);
          return Math.round(20 * values.reduce((total, score) => total + score, 0) / values.length);
        };
        const sourceScore = sourceModel ? modelScore(sourceModel.scores) : average(record.sourceScores);
        const candidateScore = candidateScores ? modelScore(candidateScores) : average(check.scores);
        const blockingIssues = (review?.issues ?? check.issues).filter(item => item.severity === 'high')
          .map(({ path, summary }) => ({ path, summary }));
        const rulesRegressed = check.scores.structure < record.sourceScores.structure || check.scores.security < record.sourceScores.security;
        const passed = !blockingIssues.length && !rulesRegressed && candidateScore >= sourceScore;
        const remaining = new Set(review?.issues.map(issue => issue.id));
        const candidate = passed && sourceModel ? { ...record.candidate,
          resolvedIssueIds: record.issues.filter(item => !remaining.has(item.id)).map(item => item.id) } : record.candidate;
        return { ...record, status: passed ? 'retest_passed' : 'retest_failed',
          candidate, retest: { experimentId: null, sourceScore, candidateScore, passed, blockingIssues, rulesRegressed }, updatedAt: now() };
      });
      return entry.retest!;
    },
    async publishRepairCandidate(input: CallContext, name: string, id: string) {
      const context = qualityContext(input);
      const entry = await records.change(context, id, record => {
        if (record.asset.name !== name) throw missing();
        if (record.status === 'published' || record.status === 'publishing') return record;
        if (record.status !== 'retest_passed' || !record.candidate) throw conflict('The repair must pass its retest before publication.');
        if (record.asset.version === 0) {
          throw workbenchError('WORKBENCH_REPAIR_PUBLISH_BASE_REQUIRED', 'Register the base Skill before publishing a candidate for external verification.', 'conflict');
        }
        return { ...record, status: 'publishing', updatedAt: now() };
      });
      if (entry.publishedVersion !== undefined) return { version: entry.publishedVersion };
      const { version } = await options.publish(context, name, entry.candidate!.files, 'workbench-repair-publish:' + id);
      await records.change(context, id, prior => prior.status === 'published' ? prior :
        { ...prior, status: 'published', publishedVersion: version, updatedAt: now() });
      return { version };
    },
    async abandonRepairCandidate(input: CallContext, name: string, id: string) {
      return repairCandidate(await records.change(qualityContext(input), id, record => {
        if (record.asset.name !== name) throw missing();
        if (record.status === 'abandoned') return record;
        if (!['pending_retest', 'retest_passed', 'retest_failed', 'optimization_failed'].includes(record.status)) {
          throw conflict('The candidate cannot be abandoned in its current state.');
        }
        return { ...record, status: 'abandoned', updatedAt: now() };
      }));
    },
    async workOnce(context: WorkspaceContext) {
      const claim = await records.claim(context, leaseMs);
      if (!claim) return false;
      const { record: claimed, token } = claim;
      const cancel = new AbortController();
      const signal = context.signal ? AbortSignal.any([context.signal, cancel.signal]) : cancel.signal;
      let running = false;
      let renewal: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (running || signal.aborted) return;
        running = true;
        renewal = records.renew(claim.context, claimed.id, claim.token, leaseMs)
          .then(owned => { if (!owned) cancel.abort(); }).catch(() => cancel.abort()).finally(() => { running = false; });
      }, Math.min(2000, Math.max(50, Math.floor(leaseMs / 3))));
      let completed: RepairRecord;
      try {
        // Never replay a call with an unknown outcome after loss of a lease or restart.
        if (claimed.progress?.attempt) throw conflict('The worker stopped during repair. Review the saved attempts before retrying.');
        const timeout = AbortSignal.timeout(300_000);
        const combined = AbortSignal.any([signal, timeout]);
        const scope = { ...claim.context, signal: combined };
        const scan = scanWorkbenchStatic(claimed.baselineFiles);
        const safe = { ...claimed.baselineFiles };
        for (const { path } of claimed.issues) safe[path] = scan.redacted.get(path) ?? claimed.baselineFiles[path];
        const complete = await options.bindRepair(scope, claimed.sourceModel?.revision);
        async function checkSource() {
          combined.throwIfAborted();
          const session = await options.getSession(scope, claimed.asset.sessionId);
          if (session.skillName !== claimed.asset.name || session.workVersion !== claimed.asset.version ||
              filesDigest(session.files) !== claimed.contentHash) throw conflict('The Skill changed during repair. Evaluate it again.');
        }
        async function checkpoint() {
          combined.throwIfAborted();
          if (!await records.checkpoint(scope, claimed, token)) {
            cancel.abort();
            combined.throwIfAborted();
          }
        }
        const result = await options.edits.propose({
          mode: 'repair', files: safe, targets: claimed.issues, signal: combined,
          async complete(prompt, step) {
            await checkSource();
            const calls = [...(claimed.progress?.calls ?? [])];
            claimed.progress = { ...step, stage: 'editing', issueCount: claimed.issues.length, calls };
            await checkpoint();
            return complete(scope, prompt, { taskId: claimed.id, operation: 'workbench-repair', attempt: step.attempt,
              json: true, timeoutMs: 120_000, onUsage: usage => calls.push(usage) });
          },
        });
        const progress = claimed.progress!;
        progress.stage = 'checking';
        await checkpoint();
        const candidate = draftFrom(result.files, result.summary, claimed, scan.declaredName || claimed.asset.name);
        if (result.restoredPaths.some(path => result.files[path] !== claimed.baselineFiles[path])) throw invalidDraft();
        await checkSource();
        progress.changedFiles = Object.keys(result.files).filter(path => claimed.baselineFiles[path] !== result.files[path]).length;
        progress.stage = 'finished';
        completed = { ...claimed, status: 'pending_retest', candidate, updatedAt: now() };
      } catch (error) {
        if (claimed.progress) claimed.progress.stage = 'failed';
        const failure = error instanceof DOMException && error.name === 'TimeoutError'
          ? workbenchError('MODEL_COMPLETION_TIMEOUT', 'The repair exceeded its time limit.', 'upstream-failure') : error;
        completed = { ...claimed, status: 'optimization_failed', error: fromError(failure, claim.context), updatedAt: now() };
      } finally {
        clearInterval(timer);
        await renewal;
      }
      if (!signal.aborted) await records.finish(claim.context, completed, claim.token);
      return true;
    },
  };
}
