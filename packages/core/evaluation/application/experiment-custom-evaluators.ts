import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationSpan } from '../../observation/interfaces/trace-service';
import type { CustomEvaluatorService } from '../interfaces/custom-evaluator-service';
import type { EvaluationEvidenceKind, Evaluator, EvaluatorDescriptor } from '../interfaces/evaluation-service';
import type { CustomExperimentEvaluators, PinnedTrajectoryEvaluator } from '../interfaces/internal/trajectory-custom-evaluators';
import { summarizeTrajectoryEvidence } from './trajectory-native';
import { judgeCustomTrajectory } from './trajectory-custom-evaluators';

function required(category: 'res' | 'traj' | undefined, systemPrompt: string, userPrompt = '') {
  const variables = new Set([...(`${systemPrompt}\n${userPrompt}`).matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map(match => match[1]));
  const result: EvaluationEvidenceKind[] = [];
  if (category !== 'traj' || variables.has('output')) result.push('output');
  if (category === 'traj' || variables.has('trajectory')) result.push('trajectory');
  if (variables.has('reference_output')) result.push('reference');
  return result;
}

export async function listPublishedExperimentEvaluators(context: WorkspaceContext,
  catalogue: Pick<CustomEvaluatorService, 'list' | 'versions'>): Promise<EvaluatorDescriptor[]> {
  const { evaluators } = await catalogue.list(context);
  const published = await Promise.all(evaluators.filter(item => item.status === 'ready' && item.evaluatorType === 'LLM')
    .map(async item => {
      const versions = await catalogue.versions(context, item.id).catch(error => {
        if (error instanceof ApplicationError && error.definition.category === 'not-found') return;
        throw error;
      });
      if (!versions) return;
      const { selected, publishedVersion } = versions;
      const current = selected.evaluator;
      if (current.evaluatorType !== 'LLM' || current.status !== 'ready' || selected.version !== publishedVersion) return;
      const { systemPrompt, userPrompt } = current.llmConfig;
      return { key: current.id, version: selected.id, source: 'custom' as const, name: current.name,
        description: current.description, required: required(current.category, systemPrompt, userPrompt) };
    }));
  return published.filter(item => item !== undefined);
}

function text(value: unknown) {
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
}

export function pinnedCustomEvaluator(definition: PinnedTrajectoryEvaluator, runtime: CustomExperimentEvaluators,
  requiresTrace = false): Evaluator {
  const evaluator = { key: definition.id, version: definition.version };
  const metadata = { evaluatorName: definition.name, evaluatorCategory: definition.category ?? (requiresTrace ? 'traj' : 'res') };
  return {
    ...evaluator, name: definition.name, ...(!requiresTrace && { source: 'custom' as const }),
    required: requiresTrace ? ['trajectory'] : required(definition.category, definition.systemPrompt, definition.userPrompt),
    async evaluate(context, input, reader) {
      const items = input.trajectory ? (await reader.read(context, input.trajectory)).items : [];
      const spans = items as unknown as readonly ObservationSpan[];
      const trace = spans.length ? summarizeTrajectoryEvidence({ spans, rootSpanId: spans.find(span => !span.parentSpanId)?.spanId ?? '' }) : undefined;
      const workspace = { ...context, workspaceId: 'workspaceId' in context && typeof context.workspaceId === 'string'
        ? context.workspaceId : context.projectId };
      const result = await judgeCustomTrajectory(workspace, definition, {
        caseInput: (input.taskInput ?? trace?.caseInput ?? '').slice(0, 4_000), datasetInput: input.datasetInput?.slice(0, 4_000),
        output: requiresTrace && trace ? trace.output : (input.output == null ? trace?.output ?? '' : text(input.output)).slice(0, 6_000),
        expectedOutput: text(input.reference).slice(0, 6_000),
        steps: trace?.steps ?? [], omittedSteps: trace?.omittedSteps ?? 0,
      }, runtime.judge, runtime.skillTool);
      const base = { caseId: input.caseId, evaluator };
      return result.score === null
        ? { ...base, status: 'unscored', reason: result.reason ?? 'EXPERIMENT_EVALUATOR_UNAVAILABLE', evidence: metadata }
        : { ...base, status: 'scored', score: result.score * 100, minimum: 0, maximum: 100,
          evidence: { ...metadata, summary: result.reason, reason: result.reason,
            ...(result.points && { points: result.points.map(({ label, score, reason }) => ({ label, score, maximum: 100, justification: reason })) }) } };
    },
  };
}
