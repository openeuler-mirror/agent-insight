import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { AgentRuntimeProvider } from '../../foundation/agent-runtime';
import type { ObservationSpan } from '../../observation/interfaces/trace-service';
import type { CandidateRetest, SkillFiles, SkillReference, SkillRetestPlan } from '../../optimization/interfaces/skill-optimization-service';
import type { DatasetService } from '../interfaces/dataset-service';
import type { EvaluationValue, EvaluatorRef, EvaluatorRegistry } from '../interfaces/evaluation-service';
import { evaluateExperimentCase, getExperimentEvaluators } from './experiments';
import { experimentError } from '../validation/experiment-input';

export interface CandidateSnapshots {
  original: SkillFiles;
  files: SkillFiles;
  originalDigest: string;
  candidateDigest: string;
}
type Pair = { input: string; reference: string; id: string; baseOutput?: EvaluationValue; candidateOutput?: EvaluationValue };
export interface BehaviorComparison { cases: readonly Pair[]; evaluators: readonly EvaluatorRef[]; runtimeVersion?: string; sourceId?: string }
const missingEvidence = (message: string) => experimentError('OPTIMIZATION_CANDIDATE_EVIDENCE_REQUIRED', 'conflict', message);

export function createCandidateComparison(options: {
  datasets: Pick<DatasetService, 'get'>;
  evaluators: EvaluatorRegistry;
  runtime?: AgentRuntimeProvider;
  readEvidence(context: WorkspaceContext, traceId: string | undefined, artifact: SkillReference): Promise<readonly ObservationSpan[]>;
}) {
  const { datasets, evaluators, runtime } = options;
  function checkCases(cases: readonly Pair[]) {
    if (!cases.length || cases.length > 32 || cases.some(item => !item.input.trim() || !item.reference.trim())) {
      throw missingEvidence('Select between 1 and 32 cases with input and reference answers.');
    }
  }
  function outputFor(spans: readonly ObservationSpan[], digest: string, target: Pair) {
    const find = spans.filter(span => (span.attributes['skill.digest'] ?? span.attributes['agent_insight.skill.digest']) === digest &&
      span.attributes['evaluation.case.id'] === target.id && span.attributes.input === target.input &&
      (span.attributes.output !== undefined || span.attributes.finalResult !== undefined));
    return find.length === 1 ? find[0].attributes.output ?? find[0].attributes.finalResult : undefined;
  }
  function verifyRuntime(key: string) {
    if (!runtime || runtime.key !== key) throw experimentError('OPTIMIZATION_CANDIDATE_RUNTIME_REQUIRED', 'unavailable',
      'Configure a Skill-capable runtime for the selected execution target.');
    return runtime;
  }
  async function plan(context: WorkspaceContext, snapshots: CandidateSnapshots, request: SkillRetestPlan): Promise<BehaviorComparison> {
    const dataset = await datasets.get(context, request.dataset.id, request.dataset.revision);
    if (dataset.digest !== request.dataset.digest) throw missingEvidence('The selected dataset revision no longer matches the supplied digest.');
    if (request.evaluators.some(evaluator => evaluator.config)) {
      throw experimentError('OPTIMIZATION_RETEST_EVALUATOR_CONFIG_UNAVAILABLE', 'unsupported-operation', 'Choose a registered evaluator without custom config.');
    }
    getExperimentEvaluators(evaluators, request.evaluators);
    const cases = dataset.cases.map(item => ({ id: item.id, input: item.input, reference: item.expectedOutput }));
    if (request.mode === 'execute_then_score') {
      checkCases(cases);
      return { cases, evaluators: request.evaluators, runtimeVersion: verifyRuntime(request.executionTarget).version };
    }
    if (!request.evidence.length || request.evidence.length > 32 || new Set(request.evidence.map(item => item.caseId)).size !== request.evidence.length) {
      throw missingEvidence('Supply distinct comparison evidence for between 1 and 32 cases.');
    }
    const byId = new Map(cases.map(item => [item.id, item]));
    const pinned = [];
    for (const item of request.evidence) {
      const target = byId.get(item.caseId);
      if (!target) throw missingEvidence('A selected case is not in the pinned dataset.');
      const spans = await options.readEvidence(context, item.evidence.traceId, item.evidence.artifact);
      const baseOutput = outputFor(spans, snapshots.originalDigest, target);
      const candidateOutput = outputFor(spans, snapshots.candidateDigest, target);
      if (baseOutput == null || candidateOutput == null) {
        throw missingEvidence('The Trace must identify the case, its exact input and an output for each selected Skill digest.');
      }
      pinned.push({ ...target, baseOutput, candidateOutput });
    }
    checkCases(pinned);
    return { cases: pinned, evaluators: request.evaluators };
  }
  async function compare(context: WorkspaceContext, snapshots: CandidateSnapshots, input: BehaviorComparison): Promise<CandidateRetest> {
    checkCases(input.cases);
    const scorers = getExperimentEvaluators(evaluators, input.evaluators);
    if (!scorers.length) throw missingEvidence('Choose an evaluator for the candidate comparison.');
    const executor = input.runtimeVersion === undefined ? undefined : runtime?.version === input.runtimeVersion ? runtime : undefined;
    if (input.runtimeVersion && !executor) throw experimentError('OPTIMIZATION_CANDIDATE_RUNTIME_REQUIRED', 'unavailable',
      'The original comparison runtime version is unavailable.');
    let base = 0;
    let changed = 0;
    async function evaluate(item: Pair, files: SkillFiles, sample?: EvaluationValue) {
      let output = sample;
      if (executor) {
        const envelope = JSON.stringify({ files, input: item.input });
        if (Buffer.byteLength(envelope) > 128 * 1024) throw missingEvidence('The Skill snapshot exceeds the comparison runtime input limit.');
        const result = await executor.run(context, { agentKey: executor.key, timeoutMs: 120_000,
          prompt: 'Use the following fixed Skill snapshot to answer this case.\n' + envelope });
        output = result.text;
      }
      if (output == null) throw missingEvidence('Both executions need a real recorded output.');
      const rows = await evaluateExperimentCase(context, 'candidate-comparison', { ...item, output }, scorers);
      if (rows.some(row => row.status !== 'scored' || typeof row.score !== 'number' || !Number.isFinite(row.score))) {
        throw missingEvidence('One or more comparison results could not be scored.');
      }
      return rows.reduce((total, row) => total + row.score!, 0);
    }
    for (const item of input.cases) {
      context.signal?.throwIfAborted();
      base += await evaluate(item, snapshots.original, item.baseOutput);
      changed += await evaluate(item, snapshots.files, item.candidateOutput);
    }
    const total = input.cases.length * scorers.length;
    return { experimentId: input.sourceId ?? null, sourceScore: base / total, candidateScore: changed / total, passed: changed >= base };
  }
  return { plan, compare };
}
