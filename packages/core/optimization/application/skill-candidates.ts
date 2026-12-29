import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { OptimizationDiagnosis, SkillCandidateOptions, SkillCandidateService, StoredCandidate } from '../interfaces/internal/skill-candidates';
import type {
  DiagnosisFindingSelection, SkillCandidate, SkillFiles,
  SkillReference, SkillDraftVerification, SkillDraft, DiagnosisOptimizationSource,
} from '../interfaces/skill-optimization-service';
import { archiveZip } from '../../foundation/common/archives/zip';
import { filesDigest, invalid, missing, skillFiles, skillWorkspaceError } from '../validation/skill-workspace-input';
import { restoreDraftFiles, verifyDraftFiles } from './skill-draft-verification';

export const candidatePrefix = 'skill-candidate-';
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (message: string) => skillWorkspaceError('CANDIDATE_STATE_CONFLICT', 'conflict', message);
const closed = (entry: StoredCandidate) => entry.status === 'abandoned' || entry.status === 'published';

type CandidateView = Omit<StoredCandidate, 'status'> & Pick<SkillCandidate, 'status'>;
function interruptedDispatch(entry: CandidateView) {
  return entry.status === 'retest_failed' && !!entry.retestProofId && !entry.retest && !entry.workflow?.stop &&
    !!entry.workflow?.settings && entry.iterationDraft?.index === entry.workflow.rounds.length + 1;
}

function canConfirmManually(entry: CandidateView) {
  return !entry.requiresTeamRetest && !!entry.workflow?.points.length && !entry.retest && !entry.workflow.stop &&
    ((entry.status === 'pending_retest' && !entry.retestProofId && !entry.workflow.rounds.length) || interruptedDispatch(entry));
}


export function selectedDiagnosisFindings(diagnosis: OptimizationDiagnosis, baseline: { name: string; version: number; digest: string },
  selection?: DiagnosisFindingSelection): readonly string[] {
  return selection ? recordedDiagnosisFindings(diagnosis, baseline, selection).map(finding => finding.explanation) : diagnosis.findings;
}

export function recordedDiagnosisFindings(diagnosis: OptimizationDiagnosis, baseline: { name: string; version: number; digest: string },
  selection: DiagnosisFindingSelection) {
  if (!selection.findings.length || selection.findings.length > 30 ||
    selection.findings.some(index => !Number.isSafeInteger(index) || index < 0) ||
    new Set(selection.findings).size !== selection.findings.length) throw invalid('findings');
  if (selection.constraints !== undefined && (selection.constraints.length > 8000 || selection.constraints.includes('\0'))) {
    throw invalid('constraints');
  }
  const available = new Map(diagnosis.recordedFindings?.map(finding => [finding.index, finding]));
  return selection.findings.map(index => {
    const finding = available.get(index);
    if (!finding || finding.skill.name !== baseline.name || finding.skill.version !== baseline.version || finding.skill.digest !== baseline.digest) {
      throw conflict('The selected finding is not linked to this recorded Skill version.');
    }
    return finding;
  });
}

function newCandidate(input: Pick<StoredCandidate, 'id' | 'name' | 'base' | 'baseVersion' | 'summary' | 'original' | 'files' |
  'fingerprint' | 'requiresTeamRetest' | 'hasRetestableSource' | 'sessionId' | 'sourceExperimentId' | 'staticEvaluationId' | 'diagnosisId' | 'verification'>): StoredCandidate {
  if (filesDigest(input.original) === filesDigest(input.files)) throw conflict('The candidate is identical to the base Skill.');
  return { ...input, status: 'pending_retest', candidateVersionLabel: 'v' + input.baseVersion + '-candidate' };
}

export function diagnosisCandidate(input: {
  sessionId: string; name: string; base: SkillReference; version: number; original: SkillFiles;
  draft: SkillDraft & { verification: SkillDraftVerification }; source: DiagnosisOptimizationSource;
}): StoredCandidate {
  const { sessionId, name, base, version, original, draft, source } = input;
  // Keep the persisted fingerprint format for candidates from existing diagnosis runs.
  const key = fingerprint([sessionId, base, draft.summary, filesDigest(draft.files), 'user', source.experimentId, undefined]);
  const candidate = newCandidate({
    id: candidatePrefix + key.slice(0, 48), fingerprint: key, name, base, baseVersion: version, original, files: draft.files,
    summary: draft.summary, verification: draft.verification, sessionId, sourceExperimentId: source.experimentId,
    diagnosisId: source.id, hasRetestableSource: Boolean(source.experimentId),
  });
  if (candidate.verification?.missingReferences.length || candidate.verification?.blockingFindings) {
    candidate.status = 'optimization_failed';
    candidate.hasRetestableSource = false;
  }
  return candidate;
}

export function createSkillCandidates(options: SkillCandidateOptions): SkillCandidateService {
  const { records, queue, catalog } = options;
  const scope = (input: CallContext): WorkspaceContext => ({ ...input,
    workspaceId: 'workspaceId' in input && typeof input.workspaceId === 'string' ? input.workspaceId : input.projectId });
  async function candidate(context: WorkspaceContext, id: string, name?: string) {
    const entry = await records.get(context, id);
    if (!entry || (name !== undefined && entry.name !== name)) throw missing();
    return entry;
  }
  async function effective(context: WorkspaceContext, entry: StoredCandidate) {
    if (!closed(entry) && (entry.lease?.expiresAt ?? 0) > Date.now()) {
      return { ...entry, retest: undefined, retestError: undefined, status: 'retesting' as const };
    }
    if (!entry.retestProofId || entry.status === 'manual_verified') return entry;
    if (closed(entry)) {
      // Older releases persisted only the proof ID. Restore their score without reopening the candidate.
      if (entry.status !== 'published' || entry.retest || entry.verificationMode === 'manual') return entry;
      const proof = await queue.read(context, entry.id, entry.retestProofId);
      return proof?.state === 'succeeded' && proof.result ? { ...entry, retest: proof.result } : entry;
    }
    const proof = await queue.read(context, entry.id, entry.retestProofId);
    if (proof?.state === 'succeeded' && proof.result) return {
      ...entry, retest: proof.result, retestError: undefined,
      status: proof.result.passed ? 'retest_passed' as const : 'retest_failed' as const,
    };
    if (proof?.state === 'failed') {
      const failed = { ...entry, retest: proof.result, retestError: proof.error, status: 'retest_failed' as const };
      // During iteration files holds the best scored draft. A failed dispatch concerns the in-flight draft instead.
      const draft = entry.iterationDraft;
      if (!draft || !interruptedDispatch(failed)) return failed;
      return { ...failed, files: draft.files, summary: draft.summary, candidateVersionLabel: 'v' + entry.baseVersion + '.' + draft.index,
        verification: verifyDraftFiles(draft.files, options.inspect(draft.files).highIssueCount) };
    }
    if (proof?.state === 'running' || proof?.state === 'queued') {
      return { ...entry, retest: undefined, retestError: undefined, status: 'retesting' as const };
    }
    return entry;
  }
  function visible(entry: CandidateView): SkillCandidate {
    const { id, baseVersion, candidateVersionLabel, summary, status, hasRetestableSource, sourceExperimentId,
      diagnosisId, retest, publishedVersion, verification, createdAt } = entry;
    const paths = [...new Set([...Object.keys(entry.original), ...Object.keys(entry.files)])].sort();
    const diff = paths.filter(path => entry.original[path] !== entry.files[path]).map(path =>
      ({ path, before: entry.original[path], after: entry.files[path] }));
    return { id, baseVersion, candidateVersionLabel, summary, status, hasRetestableSource, sourceExperimentId, publishedVersion, createdAt,
      ...(entry.requiresTeamRetest && { requiresTeamRetest: true }),
      ...(entry.workflow && { workflow: entry.workflow, verificationMode: entry.verificationMode ?? 'platform',
        manuallyVerifiedAt: entry.manuallyVerifiedAt, canConfirmManually: canConfirmManually(entry),
        canRetryVerification: interruptedDispatch(entry) }),
      ...(diagnosisId && { sourceDiagnosisId: diagnosisId }), ...(retest && { retest }),
      ...(verification && { verification }), error: entry.retestError, diff };
  }
  function assertFingerprint(entry: StoredCandidate, expected: string) {
    if (entry.fingerprint !== expected) throw conflict('The operation key was already used for another candidate.');
  }
  function publishable(entry: CandidateView) {
    if (entry.workflow && entry.verificationMode === 'manual' && entry.status === 'manual_verified' && entry.manuallyVerifiedAt) return;
    if (!entry.retest?.passed || entry.status !== 'retest_passed') throw conflict('The candidate must pass retest before publication.');
  }
  return {
    async listTeamPlans(input, diagnosisId) {
      const context = scope(input);
      if (!options.plans || !(await options.diagnose(context, diagnosisId)).requiresTeamRetest) throw missing();
      return options.plans.listTeamPlans(context, diagnosisId);
    },
    async saveTeamPlan(input, diagnosisId, asset, selection) {
      const context = scope(input);
      const diagnosis = await options.diagnose(context, diagnosisId);
      if (!options.plans || !diagnosis.requiresTeamRetest) throw missing();
      const { name, version } = await catalog.resolveVersion(context, asset);
      const findings = recordedDiagnosisFindings(diagnosis, { name, version, digest: asset.digest }, selection);
      // Reuse the original diagnosis-plan identity so previously saved plans remain idempotent.
      const hash = fingerprint([context.projectId, context.principalId, diagnosisId, asset.id, asset.revision,
        asset.digest, findings.map(finding => finding.index), selection.constraints ?? '']);
      const suffix = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
      const id = 'skill-opt-session-' + suffix;
      await options.plans.insert(context, {
        id, title: (name + ' v' + version).slice(0, 120), skillName: name, baseVersion: version,
        updatedAt: new Date().toISOString(), base: asset, revision: 0, messages: [], iterations: [], applied: {}, draftSequence: 0,
        diagnosisSource: { id: diagnosisId, workbenchId: id, constraints: selection.constraints, experimentId: diagnosis.sourceExperimentId },
        plan: { id: 'skill-opt-plan-' + suffix, status: 'draft',
          items: findings.map(({ index, code, explanation }, rank) => ({
            id: id + '-' + index, rank: rank + 1, title: explanation, route: 'core', status: 'pending',
            targetFile: 'SKILL.md', sourceFinding: { index, code },
          })) },
      });
      return { id };
    },
    async proposeFromDiagnosis(input, diagnosisId, asset, key, selection) {
      const context = scope(input);
      const id = candidatePrefix + fingerprint(['diagnosis-proposal', key]).slice(0, 48);
      const expected = fingerprint(selection ? [diagnosisId, asset, selection] : [diagnosisId, asset]);
      const prior = await records.get(context, id);
      if (prior) {
        assertFingerprint(prior, expected);
        return { id };
      }
      const [diagnosis, base] = await Promise.all([options.diagnose(context, diagnosisId), catalog.resolveVersion(context, asset)]);
      if (diagnosis.requiresTeamRetest && !selection) throw invalid('selection');
      const findings = selectedDiagnosisFindings(diagnosis, { name: base.name, version: base.version, digest: asset.digest }, selection);
      if (!findings.length) throw conflict('The diagnosis has no findings to address.');
      const proposal = await options.generate(context, { original: base.files, findings, ...(selection?.constraints && { constraints: selection.constraints }) });
      const verification = verifyDraftFiles(proposal.files, options.inspect(proposal.files).highIssueCount, proposal.restoredPaths);
      const stored = await records.put(context, newCandidate({ id, name: base.name, base: asset, baseVersion: base.version,
        original: base.files, files: proposal.files, summary: proposal.summary, fingerprint: expected, verification,
        ...(diagnosis.requiresTeamRetest && { requiresTeamRetest: true }),
        hasRetestableSource: !diagnosis.requiresTeamRetest && !!diagnosis.sourceExperimentId,
        diagnosisId, sourceExperimentId: diagnosis.sourceExperimentId }));
      assertFingerprint(stored, expected);
      return { id: stored.id };
    },
    async retestWithPlan(input, id, plan, key) {
      const context = scope(input);
      const entry = await candidate(context, id);
      if (entry.workflow) throw conflict('Use the source experiments for this candidate.');
      await options.assertSingleAgentSource(context, entry);
      const lease = randomUUID();
      await records.update(context, id, row => {
        if (closed(row) || row.status === 'optimization_failed' || (row.lease?.expiresAt ?? 0) > Date.now()) {
          throw conflict('The candidate is unavailable for retest.');
        }
        row.lease = { token: lease, expiresAt: Date.now() + 120_000 };
      });
      try {
        const proof = await queue.submit(context, entry, plan, key);
        if (proof.active) await records.update(context, id, row => {
          if (row.lease?.token !== lease || closed(row)) throw conflict('The candidate changed before retest was scheduled.');
          row.retestProofId = proof.id;
          row.retest = undefined;
          row.status = 'pending_retest';
        });
        return { id: proof.id };
      } finally {
        await records.update(context, id, row => { if (row.lease?.token === lease) row.lease = undefined; });
      }
    },
    async downloadCandidate(input, name, version, id) {
      const context = scope(input);
      const stored = await candidate(context, id, name);
      if (stored.baseVersion !== version || closed(stored)) throw missing();
      const entry = await effective(context, stored);
      const base = await catalog.getVersion(context, name, version, false);
      if (entry.base.id !== base.skill.id) throw missing();
      return archiveZip(skillFiles(entry.files));
    },
    async listCandidates(input, name, version, diagnosisId) {
      const context = scope(input);
      const base = await catalog.getVersion(context, name, version, false);
      return Promise.all((await records.list(context, base.skill.id, version, diagnosisId)).map(async entry => visible(await effective(context, entry))));
    },
    async retestCandidate(input, name, id) {
      const context = scope(input);
      const entry = await candidate(context, id, name);
      if (entry.workflow) throw conflict('Use the source experiments for this candidate.');
      await options.assertSingleAgentSource(context, entry);
      const active = await queue.latest(context, id);
      if (active && ['running', 'queued'].includes(active.state)) throw conflict('A retest is already running for this candidate.');
      const lease = randomUUID();
      await records.update(context, id, row => {
        if (closed(row) || (row.lease?.expiresAt ?? 0) > Date.now()) throw conflict('A retest is already running or the candidate is closed.');
        if (!row.hasRetestableSource) throw conflict('Choose a comparison plan or an experiment with valid baseline evidence.');
        row.lease = { token: lease, expiresAt: Date.now() + 45 * 60_000 };
      });
      try {
        const result = await options.retest(context, entry);
        await records.update(context, id, row => {
          if (row.lease?.token !== lease || closed(row)) throw conflict('The candidate changed before the retest finished.');
          row.status = result.passed ? 'retest_passed' : 'retest_failed';
          row.retest = result;
          row.retestError = undefined;
          row.retestProofId = undefined;
          row.lease = undefined;
        });
        return result;
      } finally {
        await records.update(context, id, row => { if (row.lease?.token === lease) row.lease = undefined; });
      }
    },
    async confirmManualVerification(input, name, id) {
      const context = scope(input);
      const entry = await effective(context, await candidate(context, id, name));
      if (entry.status === 'manual_verified') return visible(entry);
      if (!canConfirmManually(entry)) throw conflict('Only unverified optimization drafts can be confirmed manually.');
      const files = skillFiles(entry.files);
      const verification = verifyDraftFiles(files, options.inspect(files).highIssueCount);
      if (verification.blockingFindings || verification.missingReferences.length || filesDigest(files) === filesDigest(entry.original)) {
        throw conflict('The candidate has blocking findings or no changes.');
      }
      return records.update(context, id, row => {
        if (row.status === 'manual_verified') return visible(row);
        if (row.status !== 'pending_retest' || !row.workflow || row.retestProofId !== entry.retestProofId ||
            row.workflow.stop || row.retest || (row.lease?.expiresAt ?? 0) > Date.now() ||
            filesDigest(row.iterationDraft?.files ?? row.files) !== filesDigest(files)) {
          throw conflict('The candidate has changed. Review the current version before confirming.');
        }
        row.files = files;
        row.summary = entry.summary;
        row.candidateVersionLabel = entry.candidateVersionLabel;
        row.verification = verification;
        row.iterationDraft = undefined;
        row.workflow.current = undefined;
        row.verificationMode = 'manual';
        row.hasRetestableSource = false;
        row.manuallyVerifiedAt = new Date().toISOString();
        row.status = 'manual_verified';
        return visible(row);
      });
    },
    async publishCandidate(input, name, id) {
      const context = scope(input);
      const entry = await effective(context, await candidate(context, id, name));
      if (entry.publication) return entry.publication;
      publishable(entry);
      if (!entry.workflow) await options.assertSingleAgentSource(context, entry);
      if (entry.requiresTeamRetest && (!entry.workflow?.stop || !entry.workflow.bestRound ||
          entry.verificationMode !== 'platform' || !entry.retestProofId?.startsWith('source-retest-') ||
          !entry.workflow.points.every(point => point.team && point.traceSource === 'generate'))) {
        throw conflict('A completed full-team verification is required.');
      }
      return records.update(context, id, async (row, publish) => {
        if (row.publication) return row.publication;
        if (row.status === 'abandoned' || row.retestProofId !== entry.retestProofId || (row.lease?.expiresAt ?? 0) > Date.now()) {
          throw conflict('The candidate is unavailable for publication.');
        }
        if (!row.retestProofId || row.verificationMode === 'manual') publishable(row);
        const receipt = await publish();
        row.status = 'published';
        row.retest = entry.retest;
        row.publishedVersion = receipt.version.version;
        return row.publication = receipt;
      });
    },
    async abandonCandidate(input, name, id) {
      const context = scope(input);
      await candidate(context, id, name);
      return records.update(context, id, row => {
        if (row.status === 'published' || (row.lease?.expiresAt ?? 0) > Date.now()) {
          throw conflict('The candidate is published or is being changed.');
        }
        row.status = 'abandoned';
        row.lease = undefined;
        return visible(row);
      });
    },
  };
}

export function proposedDraft(value: string, original: SkillFiles) {
  try {
    const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(value);
    const body = JSON.parse(fenced?.[1] ?? value) as { files: SkillFiles; summary: string };
    if (!body || typeof body.summary !== 'string' || !body.summary.trim() || body.summary.length > 1024) throw invalid('summary');
    return { ...restoreDraftFiles(body.files, original), summary: body.summary.trim() };
  } catch {
    throw skillWorkspaceError('CANDIDATE_OUTPUT_INVALID', 'invalid-input', 'The model did not return a complete Skill candidate.');
  }
}
