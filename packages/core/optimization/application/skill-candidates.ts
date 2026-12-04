import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type {
  CandidateInput, CandidateRetest, DiagnosisFindingSelection, DiagnosisOptimizationFinding, SkillCandidate, SkillCatalogService, SkillFiles, SkillOptimizationService, SkillPublication,
  SkillReference, SkillRetestPlan, SkillDraftVerification, SkillDraft, DiagnosisOptimizationSource,
} from '../interfaces/skill-optimization-service';
import { filesDigest, invalid, missing, skillFiles, skillWorkspaceError } from '../validation/skill-workspace-input';
import { restoreDraftFiles, verifyDraftFiles } from './skill-draft-verification';

export const candidatePrefix = 'skill-candidate-';
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (message: string) => skillWorkspaceError('CANDIDATE_STATE_CONFLICT', 'conflict', message);
const closed = (entry: StoredCandidate) => entry.status === 'abandoned' || entry.status === 'published';

export type StoredCandidate = Omit<SkillCandidate, 'diff' | 'status'> & {
  status: Exclude<SkillCandidate['status'], 'retesting'>;
  fingerprint: string;
  name: string;
  base: SkillReference;
  original: SkillFiles;
  files: SkillFiles;
  sessionId?: string;
  staticEvaluationId?: string;
  diagnosisId?: string;
  retestProofId?: string;
  retestError?: ApiError;
  lease?: { token: string; expiresAt: number };
  publication?: SkillPublication;
};
type PublishCandidate = () => Promise<SkillPublication>;
export interface CandidateStore {
  get(context: WorkspaceContext, id: string): Promise<StoredCandidate | undefined>;
  list(context: WorkspaceContext, skillId: string, version: number, sessionId?: string, diagnosisId?: string): Promise<StoredCandidate[]>;
  put(context: WorkspaceContext, entry: StoredCandidate): Promise<StoredCandidate>;
  update<Result>(context: WorkspaceContext, id: string, transform: (entry: StoredCandidate, publish: PublishCandidate) => Result | Promise<Result>): Promise<Result>;
}
export type CandidateProof = { id: string; state: string; result?: CandidateRetest; error?: ApiError };
export interface CandidateProofQueue {
  submit(context: WorkspaceContext, candidate: StoredCandidate, plan: SkillRetestPlan, key: string): Promise<{ id: string; active: boolean }>;
  read(context: WorkspaceContext, candidateId: string, proofId: string): Promise<CandidateProof | undefined>;
  latest(context: WorkspaceContext, candidateId: string): Promise<CandidateProof | undefined>;
}
export type SkillCandidateService = Pick<SkillOptimizationService,
  'proposeFromDiagnosis' | 'retestWithPlan' | 'listCandidates' | 'createCandidate' | 'retestCandidate' | 'publishCandidate' | 'abandonCandidate'>;

export interface OptimizationDiagnosis {
  readonly findings: readonly string[];
  readonly recordedFindings?: readonly (DiagnosisOptimizationFinding & {
    readonly explanation: string;
    readonly skill: { readonly name: string; readonly version: number; readonly digest?: string };
  })[];
  readonly sourceExperimentId?: string;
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
  'fingerprint' | 'hasRetestableSource' | 'sessionId' | 'sourceExperimentId' | 'staticEvaluationId' | 'diagnosisId' | 'verification'>): StoredCandidate {
  if (filesDigest(input.original) === filesDigest(input.files)) throw conflict('The candidate is identical to the base Skill.');
  return { ...input, status: 'pending_retest', candidateVersionLabel: 'v' + input.baseVersion + '-candidate' };
}

const candidateKey = (sessionId: string, base: SkillReference, summary: string, files: SkillFiles,
  sourceKind: CandidateInput['sourceKind'], experimentId?: string, staticEvaluationId?: string) =>
  fingerprint([sessionId, base, summary, filesDigest(files), sourceKind, experimentId, staticEvaluationId]);

export function diagnosisCandidate(input: {
  sessionId: string; name: string; base: SkillReference; version: number; original: SkillFiles;
  draft: SkillDraft & { verification: SkillDraftVerification }; source: DiagnosisOptimizationSource;
}): StoredCandidate {
  const { sessionId, name, base, version, original, draft, source } = input;
  const key = candidateKey(sessionId, base, draft.summary, draft.files, 'user', source.experimentId);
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

export function createSkillCandidates(options: {
  records: CandidateStore;
  queue: CandidateProofQueue;
  catalog: Pick<SkillCatalogService, 'getVersion'> & {
    resolveVersion(context: CallContext, asset: SkillReference): Promise<{ name: string; version: number; files: SkillFiles }>;
  };
  getSession: SkillOptimizationService['getSession'];
  diagnose(context: WorkspaceContext, id: string): Promise<OptimizationDiagnosis>;
  generate(context: WorkspaceContext, input: { original: SkillFiles; findings: readonly string[]; constraints?: string }): Promise<{ files: SkillFiles; summary: string; restoredPaths: string[] }>;
  inspect(files: SkillFiles): { highIssueCount: number };
  inspectSource(context: WorkspaceContext, name: string, input: CandidateInput): Promise<boolean>;
  retest(context: WorkspaceContext, candidate: StoredCandidate): Promise<CandidateRetest>;
}): SkillCandidateService {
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
    if (!entry.retestProofId || entry.status === 'abandoned' || (entry.status === 'published' && entry.retest)) return entry;
    const proof = await queue.read(context, entry.id, entry.retestProofId);
    if (proof?.state === 'succeeded' && proof.result) return {
      ...entry, retest: proof.result, retestError: undefined, status: entry.status === 'published' ? entry.status :
        proof.result.passed ? 'retest_passed' as const : 'retest_failed' as const,
    };
    if (entry.status === 'published') return entry;
    if (proof?.state === 'failed') return { ...entry, retest: undefined, retestError: proof.error, status: 'retest_failed' as const };
    if (proof?.state === 'running' || proof?.state === 'queued') {
      return { ...entry, retest: undefined, retestError: undefined, status: 'retesting' as const };
    }
    return entry;
  }
  function visible(entry: Omit<StoredCandidate, 'status'> & Pick<SkillCandidate, 'status'>): SkillCandidate {
    const { id, baseVersion, candidateVersionLabel, summary, status, hasRetestableSource, sourceExperimentId,
      diagnosisId, retest, publishedVersion, verification, createdAt } = entry;
    const paths = [...new Set([...Object.keys(entry.original), ...Object.keys(entry.files)])].sort();
    const diff = paths.filter(path => entry.original[path] !== entry.files[path]).map(path =>
      ({ path, before: entry.original[path], after: entry.files[path] }));
    return { id, baseVersion, candidateVersionLabel, summary, status, hasRetestableSource, sourceExperimentId, publishedVersion, createdAt,
      ...(diagnosisId && { sourceDiagnosisId: diagnosisId }), ...(retest && { retest }),
      ...(verification && { verification }), error: entry.retestError, diff };
  }
  function assertFingerprint(entry: StoredCandidate, expected: string) {
    if (entry.fingerprint !== expected) throw conflict('The operation key was already used for another candidate.');
  }
  function publishable(entry: Pick<SkillCandidate, 'status' | 'retest'>) {
    if (!entry.retest?.passed || entry.status !== 'retest_passed') throw conflict('The candidate must pass retest before publication.');
  }
  return {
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
      const findings = selectedDiagnosisFindings(diagnosis, { name: base.name, version: base.version, digest: asset.digest }, selection);
      if (!findings.length) throw conflict('The diagnosis has no findings to address.');
      const proposal = await options.generate(context, { original: base.files, findings, ...(selection?.constraints && { constraints: selection.constraints }) });
      const verification = verifyDraftFiles(proposal.files, options.inspect(proposal.files).highIssueCount, proposal.restoredPaths);
      const stored = await records.put(context, newCandidate({ id, name: base.name, base: asset, baseVersion: base.version,
        original: base.files, files: proposal.files, summary: proposal.summary, fingerprint: expected, verification,
        hasRetestableSource: !!diagnosis.sourceExperimentId, diagnosisId, sourceExperimentId: diagnosis.sourceExperimentId }));
      assertFingerprint(stored, expected);
      return { id: stored.id };
    },
    async retestWithPlan(input, id, plan, key) {
      const context = scope(input);
      const entry = await candidate(context, id);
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
    async listCandidates(input, name, version, sessionId, diagnosisId) {
      const context = scope(input);
      const base = await catalog.getVersion(context, name, version, false);
      if (sessionId) {
        const session = await options.getSession(context, sessionId);
        if (session.skillName !== name || session.baseVersion !== version) throw missing();
      }
      return Promise.all((await records.list(context, base.skill.id, version, sessionId, diagnosisId)).map(async entry => visible(await effective(context, entry))));
    },
    async createCandidate(input, name, draft) {
      const context = scope(input);
      const session = await options.getSession(context, draft.sessionId);
      if (session.skillName !== name || session.baseVersion !== draft.baseVersion) throw missing();
      const version = await catalog.getVersion(context, name, draft.baseVersion, true);
      const files = skillFiles(draft.candidateFiles);
      const saved = session.diagnosisSource && session.iterations.find(iteration =>
        iteration.summary === draft.summary && filesDigest(iteration.files) === filesDigest(files));
      if (session.diagnosisSource && !saved) {
        throw conflict('Save the completed Copilot draft before creating its candidate.');
      }
      if (session.diagnosisSource) {
        const verification = verifyDraftFiles(files, options.inspect(files).highIssueCount);
        const entry = diagnosisCandidate({ sessionId: draft.sessionId, name, base: version.skill, version: draft.baseVersion,
          original: version.fileContents!, draft: { files, summary: draft.summary, verification }, source: session.diagnosisSource });
        return visible(await records.put(context, entry));
      }
      const key = candidateKey(draft.sessionId, version.skill, draft.summary, files, draft.sourceKind, draft.sourceExperimentId, draft.staticEvaluationId);
      const hasRetestableSource = await options.inspectSource(context, name, draft);
      return visible(await records.put(context, newCandidate({ id: candidatePrefix + key.slice(0, 48), name, base: version.skill,
        baseVersion: draft.baseVersion, original: version.fileContents!, files, summary: draft.summary, fingerprint: key, hasRetestableSource,
        sessionId: draft.sessionId, staticEvaluationId: draft.staticEvaluationId, sourceExperimentId: draft.sourceExperimentId })));
    },
    async retestCandidate(input, name, id) {
      const context = scope(input);
      const entry = await candidate(context, id, name);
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
    async publishCandidate(input, name, id) {
      const context = scope(input);
      const entry = await effective(context, await candidate(context, id, name));
      if (entry.publication) return entry.publication;
      publishable(entry);
      return records.update(context, id, async (row, publish) => {
        if (row.publication) return row.publication;
        if (row.status === 'abandoned' || row.retestProofId !== entry.retestProofId || (row.lease?.expiresAt ?? 0) > Date.now()) {
          throw conflict('The candidate is unavailable for publication.');
        }
        if (!row.retestProofId) publishable(row);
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
