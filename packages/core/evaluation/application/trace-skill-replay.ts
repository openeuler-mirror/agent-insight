import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TraceVerificationTarget } from '../../optimization/interfaces/skill-optimization-service';
import type { EvaluationAsset } from '../interfaces/evaluation-service';
import type { OptimizationRound } from '../interfaces/experiment-service';
import type { TraceReplayOptions } from '../interfaces/internal/workbench-native';
import type { NativeWorkbenchExperiment } from '../interfaces/internal/workbench-native-records';
import type { WorkbenchAsset } from '../interfaces/workbench-evaluation-service';
import { isOrdinaryExperimentId } from '../validation/experiment-input';
import { workbenchError } from '../validation/workbench-evaluation-input';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = () => workbenchError('SKILL_TRACE_REPLAY_UNAVAILABLE',
  'The trace experiment cannot be replayed with its original cases and evaluators.', 'conflict');

export function createTraceReplay(options: TraceReplayOptions | undefined,
  read: (context: WorkspaceContext, id: string) => Promise<{ record: NativeWorkbenchExperiment; digest: string }>) {
  async function resolveTarget(context: WorkspaceContext, target: TraceVerificationTarget) {
    const device = (await options?.targets(context))?.find(item => item.key === target.executionTarget);
    if (!device?.supportsSkillSnapshot || device.supportsTriggerRouting || device.agent !== target.agent ||
        device.selection.agent !== target.agent || (target.model && !device.models.includes(target.model)) ||
        !Number.isInteger(target.agentTimeoutSeconds) || target.agentTimeoutSeconds < 30 ||
        target.agentTimeoutSeconds > Math.min(300, device.maxTimeoutSeconds ?? 300)) {
      throw workbenchError('WORKBENCH_CAPABILITY_UNAVAILABLE',
        'Select an online instance that supports the requested Agent, model and isolated Skill execution.', 'unsupported-operation');
    }
    return { key: device.key, version: device.version, timeoutMs: target.agentTimeoutSeconds * 1000,
      deviceSelection: { ...device.selection, ...(target.model && { model: target.model }) } };
  }

  async function source(context: WorkspaceContext, id: string, asset: WorkbenchAsset, digest: string) {
    if (!options || asset.sessionId) throw invalid();
    if (isOrdinaryExperimentId(id)) return options.readOrdinary(context, id, asset, digest);
    const { record, digest: current } = await read(context, id);
    if (current !== digest || record.draft.traceSource !== 'existing' ||
        record.asset.name !== asset.name || record.asset.version !== asset.version) throw invalid();
    return { name: record.name, evaluators: record.evaluators, customEvaluatorSnapshots: record.customEvaluatorSnapshots,
      cases: record.cases.map(item => {
        const input = item.recordedInput ?? item.input;
        if (!item.selection || !input.trim()) throw invalid();
        return { ...item, input };
      }) };
  }

  // Reconstruct the baseline from the frozen experiment, never from a mutable live trace.
  async function baseline(context: WorkspaceContext, round: OptimizationRound, asset: WorkbenchAsset,
    digest: string, pinned?: EvaluationAsset): Promise<NativeWorkbenchExperiment & { dataset: EvaluationAsset }> {
    if (!options) throw invalid();
    const id = round.sourceExperimentId;
    const { name, evaluators, customEvaluatorSnapshots, cases: rows, ...policy } = await source(context, id, asset, digest);
    const cases = rows.map(row => {
      if (!row.selection || !row.input.trim()) throw invalid();
      // Dataset IDs are limited to 120 characters. Keep a stable one-to-one mapping for long execution IDs.
      const caseId = row.id.length <= 120 && row.id.trim() === row.id ? row.id : 'trace-' + hash(row.id);
      return { ...row, id: caseId, templateId: caseId, selection: { ...row.selection, caseId },
        results: row.results.map(score => ({ ...score, caseId })) };
    });
    const templates = cases.map(({ id, input, expectedOutput }) => ({ id, input, expectedOutput }));
    // A retry or another round of this task must address the same immutable dataset revision.
    const saved = pinned ?? await options.datasets.create(context, {
      name: asset.name.slice(0, 55) + ' · Skill replay · ' + round.taskId.slice(-8) + ' · ' + id.slice(-8),
      description: name.slice(0, 200), targetSkill: asset.name, tags: ['skill-replay'],
      fields: [{ key: 'input', type: 'text', label: 'Input' }, { key: 'reference_output', type: 'text', label: 'Reference' }],
      cases: cases.map(({ id, input, expectedOutput, selection }, index) => ({
        id, input, expectedOutput, values: { input, reference_output: expectedOutput },
        traceSource: { taskId: rows[index].id, traceId: selection.traceId, revision: selection.revision,
          ...(selection.executionSpanId && { spanId: selection.executionSpanId }) },
      })),
    }, hash(['skill-trace-dataset', round.taskId, id]));
    const dataset = { id: saved.id, revision: saved.revision, digest: saved.digest };
    return { id, runId: id, name, asset, createdAt: new Date().toISOString(), dataset, templates, cases, evaluators,
      customEvaluatorSnapshots, draft: { preset: 'use-case', traceSource: 'existing', dataset, evidence: cases.map(row => row.selection) },
      traceReplay: { ...policy, ordinary: isOrdinaryExperimentId(id),
        digest: hash([id, digest, asset.name, asset.version, cases, evaluators, customEvaluatorSnapshots, policy, dataset]) } };
  }

  return {
    async validateTarget(context: WorkspaceContext, target: TraceVerificationTarget, asset?: WorkbenchAsset, digest?: string) {
      if (!asset || !digest) throw invalid();
      await resolveTarget(context, target);
      await source(context, target.sourceExperimentId, asset, digest);
    },
    async prepare(context: WorkspaceContext, round: OptimizationRound, digest: string,
      files: Readonly<Record<string, string>>, { asset, target }: { asset: WorkbenchAsset; target: TraceVerificationTarget }) {
      if (target.sourceExperimentId !== round.sourceExperimentId) throw invalid();
      const execution = await resolveTarget(context, target);
      const record = await baseline(context, round, asset, digest);
      record.draft = { preset: 'use-case', traceSource: 'generate', dataset: record.dataset,
        caseIds: record.templates.map(row => row.id), evaluators: record.evaluators, executionTarget: target.executionTarget,
        model: target.model, agentTimeoutSeconds: target.agentTimeoutSeconds };
      record.runtime = { ...execution, files };
      return record;
    },
    baseline,
  };
}
