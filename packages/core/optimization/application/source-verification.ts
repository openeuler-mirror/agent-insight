import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { teamFindingOwner, isTeamDiagnosis, readCaseDiagnosisContext } from '../../diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisRun } from '../../diagnosis/interfaces/diagnosis-service';
import type { DiagnosisPointOptions, DiagnosisPointReader, DiagnosisPointTarget, DiagnosisVerificationSource,
  StoredCandidate, VerificationOptions } from '../interfaces/internal/skill-candidates';
import type { CandidateRetest, SkillCandidate, SkillFiles, SkillReference, SourceFinding, SourcePointRef, TraceVerificationTarget, VerificationSettings } from '../interfaces/skill-optimization-service';
import { filesDigest, invalid, missing, skillFiles, skillWorkspaceError } from '../validation/skill-workspace-input';
import { candidatePrefix } from './skill-candidates';
import { verifyDraftFiles } from './skill-draft-verification';
import { evaluateRound, isVerificationPoint, selectSources } from './experiment-iterations';

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const conflict = () => skillWorkspaceError('SOURCE_CHANGED', 'conflict', 'The candidate or its source has changed. Recheck the selected experiments.');
const check = (entry: StoredCandidate | undefined, proof: string) => {
  if (!entry?.workflow?.settings || entry.verificationMode === 'manual' || entry.retestProofId !== proof || entry.status !== 'pending_retest') throw conflict();
  return entry;
};

// Keep all source references for verification, but send each instruction to the model only once.
function uniqueInstructions(points: readonly SourceFinding[]) {
  const normalize = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').replace(/[。.]+$/u, '');
  const instructions = new Map<string, string>();
  for (const point of points) {
    const key = JSON.stringify([point.category, normalize(point.title), normalize(point.change)]);
    if (!instructions.has(key)) instructions.set(key, point.title + ' · ' + point.change);
  }
  return [...instructions.values()];
}

function sourcePointKey(point: SourcePointRef) {
  if (!point || Object.keys(point).length !== 2 || typeof point.diagnosisId !== 'string' || !point.diagnosisId ||
      point.diagnosisId !== point.diagnosisId.trim() || point.diagnosisId.length > 256 || point.diagnosisId.includes('\0') ||
      !Number.isSafeInteger(point.findingIndex) || point.findingIndex < 0) throw invalid('sourcePoints');
  return hash(['diagnosis', point.diagnosisId, point.findingIndex]);
}

function targetsBySource({ sources, traceTargets = [] }: VerificationSettings) {
  const targets = new Map<string, TraceVerificationTarget>();
  for (const target of traceTargets) {
    if (!sources.includes(target.sourceExperimentId) || targets.has(target.sourceExperimentId) ||
        !target.agent.trim() || !target.executionTarget.trim() || (target.model !== undefined && !target.model.trim()) ||
        !Number.isSafeInteger(target.agentTimeoutSeconds) || target.agentTimeoutSeconds < 30 || target.agentTimeoutSeconds > 300) {
      throw invalid('traceTargets');
    }
    targets.set(target.sourceExperimentId, target);
  }
  return targets;
}

export function createDiagnosisPointReader(options: DiagnosisPointOptions): DiagnosisPointReader {
  function diagnosisPoints(run: DiagnosisRun, asset: DiagnosisPointTarget): SourceFinding[] {
    const cluster = isTeamDiagnosis(run);
    const source = readCaseDiagnosisContext(run);
    const { recordedFindings } = options.evidence(run, source?.experimentId);
    return recordedFindings.flatMap(({ index, skill, explanation, code, evidence }) => {
      if (skill.name !== asset.name || skill.version !== asset.version || skill.digest !== asset.digest || !explanation.trim()) return [];
      const owner = cluster && teamFindingOwner(run, index);
      if (cluster && !owner) return [];
      const team = owner && { ...owner, rootTraceId: source?.traceId, revision: source?.traceRevision };
      const guidance = run.findings?.[index]?.correctionGuidance?.trim();
      const [summary, ...details] = explanation.trim().split(/\r?\n/);
      const traces = evidence.some(item => item.traceId) ? evidence : run.evidence ?? [];
      const traceIds = new Set(traces.flatMap(item => item.traceId ? [item.traceId] : []));
      if (source?.traceId) traceIds.add(source.traceId);
      return [{
        id: hash(['diagnosis', run.id, index]), diagnosisId: run.id, findingIndex: index, category: 'diagnosis',
        digest: hash([run.id, index, skill, code, explanation, evidence, ...(guidance ? [guidance] : []), ...(team ? [team] : [])]),
        ...(team && { team }),
        title: (details.length ? summary : code.trim() || summary).slice(0, 180),
        change: (guidance || details.join('\n').trim() || summary).slice(-1200),
        traceIds: [...traceIds], caseIds: source?.caseId ? [source.caseId] : [],
        ...(source?.experimentId && { experimentId: source.experimentId }),
        ...(source?.experimentName && { experimentName: source.experimentName }),
        ...(run.createdAt && { reviewedAt: run.createdAt }),
      }];
    });
  }

  return {
    async loadDiagnosisPoints(context, name, version, cursor) {
      const base = await options.catalog.getVersion(context, name, version, false);
      const { items, nextCursor } = await options.runs.listRuns(context, { limit: 50, cursor });
      const asset = { name: base.name, version: base.version, digest: base.skill.digest };
      return { asset, points: items.flatMap(run => diagnosisPoints(run, asset)), ...(nextCursor && { nextCursor }) };
    },
    async diagnosisPoint(context, asset, diagnosisId, findingIndex) {
      const run = await options.runs.getRun(context, diagnosisId);
      const point = diagnosisPoints(run, asset).find(item => item.findingIndex === findingIndex);
      if (!point) throw skillWorkspaceError('SOURCE_CHANGED', 'conflict', 'The diagnosis finding is no longer linked to this Skill version.');
      return point;
    },
  };
}

export function createSourceVerification(options: VerificationOptions) {
  const { runtime, records } = options;
  async function readDiagnosisSource(context: WorkspaceContext, asset: DiagnosisPointTarget, id: string, team?: SourceFinding["team"]) {
    try {
      const backend = team ? runtime.team?.(asset, team) : runtime;
      const source = await backend?.diagnosisSource?.(context, id, { name: asset.name, version: asset.version });
      if (source && source.id === id && source.skill === asset.name && source.version === asset.version &&
          (!source.skillFiles || filesDigest(source.skillFiles) === asset.digest)) return source;
    } catch (error) {
      // Retired, unsupported or incomplete experiments are still useful as diagnosis evidence.
      if (!(error instanceof ApplicationError) ||
          !['not-found', 'gone', 'unsupported-operation', 'conflict'].includes(error.definition.category)) throw error;
    }
  }
  async function resolveDiagnosisSources(context: WorkspaceContext, asset: DiagnosisPointTarget, points: readonly SourceFinding[]) {
    const sources = new Map<string, DiagnosisVerificationSource | undefined>();
    const digests = new Map<string, string>();
    const linked: SourceFinding[] = [];
    for (const original of points) {
      if (!original.diagnosisId) { linked.push(original); continue; }
      const { traceSource: _previous, ...point } = original;
      const id = point.experimentId;
      if (!id || !point.caseIds.length) { linked.push(point); continue; }
      const key = JSON.stringify([id, point.team]);
      if (!sources.has(key)) sources.set(key, await readDiagnosisSource(context, asset, id, point.team));
      const source = sources.get(key);
      if (!source || !point.caseIds.every(caseId => {
        const trace = source.failedCases.get(caseId);
        return source.failedCases.has(caseId) && (!trace || point.traceIds?.includes(trace));
      })) { linked.push(point); continue; }
      digests.set(id, source.digest);
      linked.push({ ...point, ...(point.team && { team: { ...point.team, caseCount: source.caseCount } }), traceSource: source.traceSource, experimentName: source.name });
    }
    return { points: linked, digests };
  }
  async function listDiagnosisPoints(context: WorkspaceContext, name: string, version: number, cursor?: string) {
    const { asset, points, nextCursor } = await options.loadDiagnosisPoints(context, name, version, cursor);
    const linked = await resolveDiagnosisSources(context, asset, points);
    return { points: linked.points, ...(nextCursor && { nextCursor }) };
  }
  async function diagnosisFinding(context: WorkspaceContext, asset: DiagnosisPointTarget, diagnosisId: string, findingIndex: number) {
    const point = await options.diagnosisPoint(context, asset, diagnosisId, findingIndex);
    if (!point || point.diagnosisId !== diagnosisId || point.findingIndex !== findingIndex || point.category !== 'diagnosis') throw conflict();
    return point;
  }
  async function validateDiagnoses(context: WorkspaceContext, entry: StoredCandidate) {
    const linked = entry.workflow!.points.filter(point => point.diagnosisId && isVerificationPoint(point));
    if (!linked.length) return;
    const asset = { name: entry.name, version: entry.baseVersion, digest: entry.base.digest };
    const current = [];
    for (const point of linked) {
      const found = await diagnosisFinding(context, asset, point.diagnosisId!, point.findingIndex!);
      if (found.digest !== point.digest || found.experimentId !== point.experimentId ||
          !isDeepStrictEqual(found.caseIds, point.caseIds) || !isDeepStrictEqual(found.traceIds, point.traceIds)) throw conflict();
      current.push(found);
    }
    const { points, digests } = await resolveDiagnosisSources(context, asset, current);
    if (points.some((point, index) => !point.traceSource || point.traceSource !== linked[index].traceSource ||
      entry.diagnosisSourceDigests?.[point.experimentId!] !== digests.get(point.experimentId!))) throw conflict();
  }
  function sourceDigest(entry: StoredCandidate, id: string) {
    const digest = entry.diagnosisSourceDigests?.[id] ??
      entry.workflow!.points.find(item => !item.diagnosisId && item.experimentId === id)?.digest;
    if (!digest) throw conflict();
    return digest;
  }

  function validate(files: SkillFiles, original: SkillFiles) {
    options.assertSafe(skillFiles(files));
    const verification = verifyDraftFiles(files, options.inspect(files).highIssueCount);
    if (verification.blockingFindings || verification.missingReferences.length || filesDigest(files) === filesDigest(original)) {
      throw skillWorkspaceError('VERIFICATION_BLOCKED', 'conflict', 'Check for blocking findings, missing files or an unchanged Skill.');
    }
    return verification;
  }
  async function proposeFromExperiments(context: WorkspaceContext, asset: SkillReference,
    selected: SourcePointRef[], constraints: string | undefined, key: string, verificationMode?: SkillCandidate['verificationMode']) {
    if (!Array.isArray(selected) || !selected.length || selected.length > 30 ||
        new Set(Array.from(selected, sourcePointKey)).size !== selected.length) {
      throw invalid('sourcePoints');
    }
    const id = candidatePrefix + hash(['experiment-optimization', key]).slice(0, 48);
    const fingerprint = hash([asset, selected, constraints, ...(verificationMode ? [verificationMode] : [])]);
    const prior = await records.get(context, id);
    if (prior && prior.fingerprint !== fingerprint) throw conflict();
    if (prior) return { id };
    const base = await options.catalog.resolveVersion(context, asset);
    const selectedPoints: SourceFinding[] = [];
    const target = { name: base.name, version: base.version, digest: asset.digest };
    for (const { diagnosisId, findingIndex } of selected) {
      selectedPoints.push(await diagnosisFinding(context, target, diagnosisId, findingIndex));
    }
    const { points, digests } = await resolveDiagnosisSources(context, target, selectedPoints);
    const team = points.find(point => point.team)?.team;
    if (team && (verificationMode === 'manual' || points.some(point => !point.traceSource ||
        point.team?.member !== team.member || point.team.subjectId !== team.subjectId))) {
      throw skillWorkspaceError('TEAM_RETEST_REQUIRED', 'conflict', 'Select verified findings for one team member and run a complete team replay.');
    }
    if (!digests.size && verificationMode === 'platform') throw conflict();
    const mode = verificationMode ?? (digests.size ? 'platform' : 'manual');
    const draft = await options.generate(context, { original: base.files, findings: uniqueInstructions(points), constraints });
    const verification = validate(draft.files, base.files);
    const saved = await records.put(context, { id, name: base.name, fingerprint, base: asset, baseVersion: base.version,
      original: base.files, files: draft.files, summary: draft.summary, verification, verificationMode: mode,
      ...(team && { requiresTeamRetest: true as const }),
      hasRetestableSource: mode === 'platform', constraints,
      ...(digests.size && { diagnosisSourceDigests: Object.fromEntries(digests) }),
      workflow: { points, rounds: [] }, candidateVersionLabel: 'v' + base.version + '.1', status: 'pending_retest' });
    if (saved.fingerprint !== fingerprint) throw conflict();
    return { id: saved.id };
  }
  async function verifyFromExperiments(context: WorkspaceContext, id: string, requested: VerificationSettings,
    key: string, files?: SkillFiles) {
    const { maxRounds, goal, scoreThreshold = 80, ...rest } = requested;
    if (!Number.isInteger(scoreThreshold) || scoreThreshold < 0 || scoreThreshold > 100) throw invalid('scoreThreshold');
    const entry = await records.get(context, id);
    if (!entry?.workflow) throw missing();
    if (entry.status !== 'pending_retest' || entry.verificationMode === 'manual') throw conflict();
    const { points } = entry.workflow;
    // Only an already accepted plan can use the legacy full-score rule. Keep the
    // REST field order in the fingerprint so omitted and explicit 80 are identical.
    const saved = entry.retestProofId && entry.workflow.settings;
    const settings = saved && saved.scoreThreshold === undefined
      ? requested : { maxRounds, goal, scoreThreshold, ...rest };
    // Previously queued workflows may have selected only one source per equivalent finding.
    const locked = !!entry.retestProofId && isDeepStrictEqual(entry.workflow.settings, settings);
    const selected = locked ? settings.sources : selectSources(points, settings.sources);
    const targets = targetsBySource(settings);
    const fingerprint = hash([id, settings, files]);
    const prior = entry.retestProofId && await options.readProof(context, id, entry.retestProofId);
    const retry = !!prior && prior.state === 'failed' && !prior.result && !!entry.iterationDraft &&
      !entry.workflow.stop && !files && locked;
    if (!entry.retestProofId || retry) {
      const asset = { name: entry.name, version: entry.baseVersion };
      await validateDiagnoses(context, entry);
      for (const sourceId of selected) {
        const related = points.filter(point => isVerificationPoint(point) && point.experimentId === sourceId);
        const historical = related.filter(point => !point.diagnosisId);
        let existing = related.some(point => point.traceSource === 'existing');
        if (historical.length) {
          const source = await runtime.source(context, sourceId, asset);
          existing = source.traceSource === 'existing';
          if (source.id !== sourceId || (source.manualOnly && !existing) || source.skill !== entry.name ||
              source.version !== entry.baseVersion || historical.some(point => point.digest !== source.digest ||
                !source.findings.some(row => row.id === point.id)) ||
              related.some(point => point.traceSource && point.traceSource !== source.traceSource)) throw conflict();
        }
        const target = targets.get(sourceId);
        if (existing !== !!target) throw invalid('traceTargets');
        if (target) await runtime.validateTarget?.(context, target, asset, sourceDigest(entry, sourceId));
      }
    }
    return records.updateWithSession(context, id, async (row, db) => {
      if (!row.workflow || row.status !== 'pending_retest' || row.verificationMode === 'manual') throw conflict();
      const { id: proof, state } = await options.enqueue(db, context, id, key, fingerprint);
      if (row.retestProofId === proof) return { id: proof };
      if (row.retestProofId !== entry.retestProofId || state !== 'queued') throw conflict();
      if (row.retestProofId) {
        if (!retry || !row.iterationDraft || row.workflow.stop) throw conflict();
        // Retry only the interrupted round. Preserve prior scores and the exact candidate being dispatched.
        row.retryAttempt = proof;
        row.workflow.current = undefined;
      } else {
        row.files = files ?? row.files;
        row.verification = validate(row.files, row.original);
        row.workflow.settings = settings;
      }
      row.retestProofId = proof;
      return { id: proof };
    });
  }
  async function run(context: WorkspaceContext, id: string, proof: string): Promise<CandidateRetest> {
    async function current() {
      context.signal?.throwIfAborted();
      return check(await records.get(context, id), proof);
    }
    const entry = await current();
    const { settings, points } = entry.workflow!;
    const { maxRounds, sources, scoreThreshold, protect } = settings!;
    const targets = targetsBySource(settings!);
    const asset = { name: entry.name, version: entry.baseVersion };
    const owner = points[0].team;
    const teamReplay = owner && runtime.team?.({ ...asset, digest: entry.base.digest }, owner);
    if (entry.requiresTeamRetest && (!teamReplay || targets.size)) throw conflict();
    const replay = teamReplay ?? runtime;
    const digests = sources.map(source => sourceDigest(entry, source));
    if (!entry.workflow!.stop) await validateDiagnoses(context, entry);
    async function loadResults(ids: string[]) {
      const results = [];
      for (const [i, experimentId] of ids.entries()) {
        results.push(await replay.result(context, experimentId, sources[i], digests[i], async () => { await current(); },
          scoreThreshold, protect));
      }
      return results;
    }
    for (;;) {
      const state = await current();
      const { rounds, stop, bestRound } = state.workflow!;
      if (stop) {
        const winner = rounds[(bestRound ?? rounds.length) - 1];
        return { passed: bestRound !== undefined, experimentId: winner.experiments[0].experimentId,
          sourceScore: 100 * winner.initial / winner.total, candidateScore: 100 * winner.passed / winner.total };
      }
      const round = rounds.length + 1;
      if (round > maxRounds) throw conflict();
      let draft = state.iterationDraft;
      if (!draft || draft.index !== round) {
        if (round === 1) {
          draft = { files: state.files, summary: state.summary, index: round };
        } else {
          const last = rounds[rounds.length - 1];
          const previous = await loadResults(last.experiments.map(item => item.experimentId));
          const inputs = uniqueInstructions(points);
          const proposal = await options.generate(context, { original: state.files, constraints: state.constraints,
            findings: [...inputs, 'Last verification failures: ' + JSON.stringify(previous.map(item => item.failed)).slice(0, 64000)] });
          validate(proposal.files, state.original);
          draft = { files: proposal.files, summary: proposal.summary, index: round };
        }
        draft = await records.update(context, id, row => {
          const workflow = check(row, proof).workflow!;
          if (workflow.rounds.length !== round - 1) throw conflict();
          return row.iterationDraft ??= draft!;
        });
      }
      const ids: string[] = [];
      try {
        for (const [i, sourceExperimentId] of sources.entries()) {
          await current();
          const target = targets.get(sourceExperimentId);
          const operation = { taskId: id, round, maxRounds, sourceExperimentId };
          ids.push(target
            ? await runtime.start(context, operation, digests[i], draft.files, state.retryAttempt, { asset, target })
            : await replay.start(context, operation, digests[i], draft.files, state.retryAttempt));
          await records.update(context, id, row => {
            const workflow = check(row, proof).workflow!;
            if (workflow.rounds.length !== round - 1) throw conflict();
            workflow.current = { round, ids: [...ids] };
          });
        }
        const results = await loadResults(ids);
        const outcome = evaluateRound(settings!, rounds, results.map(item => item.score), draft.summary,
          entry.requiresTeamRetest ? points : []);
        await records.update(context, id, row => {
          const workflow = check(row, proof).workflow!;
          if (workflow.rounds.length !== round - 1) throw conflict();
          workflow.rounds.push(outcome.current);
          workflow.current = undefined;
          workflow.bestRound = outcome.bestRound;
          workflow.stop = outcome.stop;
          if (outcome.bestRound === round) {
            row.files = draft.files;
            row.summary = draft.summary;
            row.candidateVersionLabel = 'v' + row.baseVersion + '.' + round;
            row.verification = validate(draft.files, row.original);
          }
          row.iterationDraft = undefined;
        });
      } catch (error) {
        // Shutdown or a lost lease can be retried with the same operation keys.
        if (!context.signal?.aborted) await Promise.allSettled(ids.map(experimentId => replay.cancel(context, experimentId, id)));
        throw error;
      }
    }
  }
  return { listDiagnosisPoints, proposeFromExperiments, verifyFromExperiments, run };
}
