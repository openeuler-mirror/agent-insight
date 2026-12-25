import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationSpan } from '../../observation/interfaces/trace-service';
import type { CustomEvaluatorService } from '../interfaces/custom-evaluator-service';
import type { EvaluationEvidenceKind, Evaluator, EvaluatorDescriptor } from '../interfaces/evaluation-service';
import type { CustomExperimentEvaluators, PinnedTrajectoryEvaluator } from '../interfaces/internal/trajectory-custom-evaluators';
import { summarizeTrajectoryEvidence } from './trajectory-native';
import { normalizeEvaluatorOutput } from '../validation/evaluator-output-normalization';
import { judgeCustomTrajectory, normalizedSkillJudgement, readJudgeObject, requestEvaluatorJudgement } from './trajectory-custom-evaluators';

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

function ordinaryTrajectoryPrompt(spans: readonly ObservationSpan[]) {
  const tools = spans.filter(({ attributes: a }) => a.kind === 'tool' || a.type === 'tool' || a.role === 'tool' ||
    a['gen_ai.operation.name'] === 'execute_tool' || a['gen_ai.tool.name'] || a.toolName)
    .sort((a, b) => a.startTimeUnixNano.length - b.startTimeUnixNano.length ||
      a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) || a.spanId.localeCompare(b.spanId));
  if (!tools.length) return '';
  const lines = [`工具调用序列（共 ${tools.length} 次）：`];
  const failures: string[] = [];
  for (const [index, span] of tools.entries()) {
    const a = span.attributes;
    const name = text(a['gen_ai.tool.name'] || a.toolName || span.name);
    if (index < 200) lines.push(`${index + 1}. ${name}`);
    const status = text(a['tool.status'] ?? a.executionStatus ?? a.status).toLowerCase();
    const error = text(a['tool.error.message'] || a['error.message']);
    if (failures.length < 20 && (error || a.failed === true || a['otel.status_code'] === 2 || a['otel.status_code'] === 'ERROR' ||
        ['error', 'failed', 'failure'].includes(status))) {
      failures.push((error ? name + '：' + error : name).slice(0, 200));
    }
  }
  if (failures.length) lines.push('失败项：' + failures.join('、'));
  return lines.join('\n');
}

function invalidJudgeOutput() {
  const error = new Error('The evaluator returned an invalid scoring object.');
  error.name = 'JudgeOutputParseError';
  return error;
}

function ordinaryJudgeOutput(answer: string, criteria: PinnedTrajectoryEvaluator['criteria'], hasSkills: boolean) {
  const raw = readJudgeObject(answer);
  if (!raw) throw invalidJudgeOutput();
  const output = hasSkills ? normalizedSkillJudgement(raw, true)
    : normalizeEvaluatorOutput({ ...raw, summary: raw.summary ?? raw.reason,
      evidence: raw.evidence ?? (typeof raw.reason === 'string' ? raw.reason : undefined) });
  if (output.evidence && 'json' in output.evidence &&
      (output.evidence.json as { type?: string } | null)?.type === 'custom-evaluator-runtime-v1') throw invalidJudgeOutput();
  const reasons = new Map<string, string>();
  if (Array.isArray(raw.points)) {
    for (const point of raw.points) {
      if (typeof point?.label === 'string' && typeof point.reason === 'string') reasons.set(point.label.trim(), point.reason);
    }
  }
  const points = output.points?.filter(point => !criteria?.length || criteria.some(item => item.label === point.label))
    .map(point => ({ ...point, ...(point.score !== undefined && { maximum: 100 }),
      ...(reasons.has(point.label) && { justification: reasons.get(point.label) }) }));
  return { ...output, points };
}

export function pinnedCustomEvaluator(definition: PinnedTrajectoryEvaluator, runtime: CustomExperimentEvaluators,
  requiresTrace = false): Evaluator {
  const evaluator = { key: definition.id, version: definition.version };
  const metadata = { evaluatorName: definition.name, evaluatorCategory: definition.category ?? (requiresTrace ? 'traj' : 'res') };
  return {
    ...evaluator, name: definition.name, ...(!requiresTrace && { source: 'custom' as const, ...(definition.skills?.length && { readsOptionalTrajectory: true }) }),
    required: requiresTrace ? ['trajectory'] : required(definition.category, definition.systemPrompt, definition.userPrompt),
    async evaluate(context, input, reader) {
      if (!runtime.judge) throw new Error('Custom grading requires the verifier');
      const page = input.trajectory ? await reader.read(context, input.trajectory) : undefined;
      const spans = [...(page?.items ?? [])] as unknown as ObservationSpan[];
      if (!requiresTrace && input.trajectory) {
        const seen = new Set<string>();
        let cursor = page?.nextCursor;
        while (cursor !== undefined) {
          context.signal?.throwIfAborted();
          if (seen.has(cursor)) throw new Error('Trace pagination did not advance');
          seen.add(cursor);
          const next = await reader.read(context, input.trajectory, cursor);
          for (const item of next.items) spans.push(item as unknown as ObservationSpan);
          cursor = next.nextCursor;
        }
      }
      const trace = spans.length ? summarizeTrajectoryEvidence({ spans, rootSpanId: spans.find(span => !span.parentSpanId)?.spanId ?? '' }) : undefined;
      const workspace = { ...context, workspaceId: 'workspaceId' in context && typeof context.workspaceId === 'string'
        ? context.workspaceId : context.projectId };
      const base = { caseId: input.caseId, evaluator };
      if (!requiresTrace) {
        const fields = { input: input.taskInput ?? trace?.caseInput ?? '', dataset_input: input.datasetInput ?? '',
          output: text(input.output ?? trace?.output), reference_output: text(input.reference),
          trajectory: ordinaryTrajectoryPrompt(spans) };
        const used: Record<string, string> = {};
        const render = (template: string) => template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (token, key) => {
          if (!Object.hasOwn(fields, key)) return token;
          used[key] = fields[key as keyof typeof fields];
          return used[key].trim() || '(未提供)';
        });
        const system = render(definition.systemPrompt);
        const user = render(definition.userPrompt ?? '');
        const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
        if ('dataset_input' in used && (!normalize(fields.dataset_input) || !normalize(fields.input).includes(normalize(fields.dataset_input)))) {
          return { ...base, status: 'unscored', reason: 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH', evidence: metadata };
        }
        const criteria = definition.criteria;
        const hasSkills = Boolean(definition.skills?.length);
        const fieldsInstruction = hasSkills ? 'required fields verdict (pass/warn/fail), summary and score (0–100)'
          : 'verdict (pass/warn/fail), summary and optional score (0–100)';
        const prompt = [user, criteria?.length ? 'Score each listed criterion using its exact label: ' + JSON.stringify(criteria)
          : 'Identify 2–6 relevant scoring points when appropriate.',
          'Return one JSON object with ' + fieldsInstruction + '. Include points [{label, score, evidence:{md}}] and overall evidence {md} or {json} when available.',
          ...(definition.skills ?? []).map(skill => skill.name + ': ' + skill.rubric),
          definition.skills?.length && JSON.stringify({ caseInput: fields.input, output: fields.output })].filter(Boolean).join('\n\n');
        const skillInput = definition.skills?.length ? JSON.stringify({ caseInput: fields.input, output: fields.output,
          ...('dataset_input' in used && { datasetInput: fields.dataset_input }),
          ...('reference_output' in used && { expectedOutput: fields.reference_output }),
          trajectory: fields.trajectory, steps: trace?.steps ?? [], omittedSteps: trace?.omittedSteps ?? 0 }) : '';
        const startedAt = Date.now();
        const { answer } = await requestEvaluatorJudgement(workspace, definition, runtime.judge, prompt, skillInput, runtime.skillTool, system);
        const { score, points, evidence, summary, verdict } = ordinaryJudgeOutput(answer, criteria, hasSkills);
        const evaluationTraceId = await runtime.recordTrace?.(workspace, {
          evaluator: definition, caseId: input.caseId, agentName: definition.skills?.length ? definition.name : 'experiment-judge',
          input: fields.input, output: summary || answer, steps: [], timing: { startedAt, endedAt: Date.now() },
        });
        const resultBase = { ...base, ...(evaluationTraceId && { evaluationTraceId }) };
        const detail = { ...metadata, ...evidence, ...(summary && { summary, reason: summary }), ...(verdict && { verdict }),
          ...(points?.length && { points }) };
        return score === undefined
          ? { ...resultBase, status: 'unscored', reason: summary ?? 'EXPERIMENT_CUSTOM_TOTAL_ABSENT', evidence: detail }
          : { ...resultBase, status: 'scored', score, minimum: 0, maximum: 100, evidence: detail };
      }
      const result = await judgeCustomTrajectory(workspace, definition, {
        caseInput: (input.taskInput ?? trace?.caseInput ?? '').slice(0, 4_000), datasetInput: input.datasetInput?.slice(0, 4_000),
        output: requiresTrace && trace ? trace.output : (input.output == null ? trace?.output ?? '' : text(input.output)).slice(0, 6_000),
        expectedOutput: text(input.reference).slice(0, 6_000),
        steps: trace?.steps ?? [], omittedSteps: trace?.omittedSteps ?? 0,
      }, runtime.judge, runtime.skillTool);
      return result.score === null
        ? { ...base, status: 'unscored', reason: result.reason ?? 'EXPERIMENT_EVALUATOR_UNAVAILABLE', evidence: metadata }
        : { ...base, status: 'scored', score: result.score * 100, minimum: 0, maximum: 100,
          evidence: { ...metadata, summary: result.reason, reason: result.reason,
            ...(result.points && { points: result.points.map(({ label, score, reason }) => ({ label, score, maximum: 100, justification: reason })) }) } };
    },
  };
}
