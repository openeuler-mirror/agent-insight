import { contentHash, DiagnosisError, type DiagnosisSnapshot } from '@/lib/diagnosis/contracts';
import { diagnosisCoreRequest, freezeCoreDiagnosisAssets, type CoreDiagnosisRun } from '@/lib/storage-core/diagnosis-consumer';
import { requireCoreExperimentContext } from '@/lib/storage-core/experiments';
import type { Artifacts } from './presentation';
import { exportAgentDebugTraceBundle } from './core-trace';
import { evaluationPreview } from './input';

export const AGENT_DEBUG_GENERATOR = 'agent-debug-diagnosis:report';

export async function listDiagnosedExecutionIds() {
  const runs = await diagnosisCoreRequest<Array<Pick<AgentDebugCoreRun, 'execution_id' | 'generator' | 'status'>>>(
    'list', { limit: 1000 });
  return [...new Set(runs.flatMap(run => run.generator === AGENT_DEBUG_GENERATOR
    && ['done', 'pending', 'queued', 'running'].includes(run.status) && run.execution_id ? [run.execution_id] : []))];
}

function source(experimentId: string, caseId: string, resultIds: string[]) {
  return {
    source_kind: 'experiment', generator: AGENT_DEBUG_GENERATOR, experiment_id: experimentId, case_id: caseId,
    result_ids: [...new Set(resultIds)].sort(),
  };
}

const coreRequestKey = (key: string) => 'agent-debug:' + key;
type Preview = { snapshot: DiagnosisSnapshot; input_hash: string };

export async function prepareAgentDebugEvaluation(experimentId: string, caseId: string, resultIds: string[]) {
  const body = { ...await freezeCoreDiagnosisAssets(), ...source(experimentId, caseId, resultIds) };
  const initial = await diagnosisCoreRequest<Preview>('preview', body);
  const bundle = await exportAgentDebugTraceBundle(initial.snapshot.execution.id);
  const bound = { ...body, bundle_hash: contentHash({ ...bundle, exportedAt: undefined }) };
  const confirmed = await diagnosisCoreRequest<Preview>('preview', bound);
  if (contentHash(initial.snapshot) !== contentHash(confirmed.snapshot)) {
    throw new DiagnosisError('评测或执行已变化，请重新确认输入', 409);
  }
  const preview = evaluationPreview(confirmed.snapshot, bundle);
  return { body: bound, snapshot: confirmed.snapshot, bundle, preview: { ...preview, inputHash: confirmed.input_hash } };
}

export interface AgentDebugCoreReport {
  schema: 'agent-debug';
  artifacts: Pick<Artifacts, 'trajectory' | 'profile' | 'scan' | 'review' | 'output' | 'validation'>;
  auditTraceTaskId?: string;
  rootId?: string;
  sourceHash?: string;
  startedAt?: number;
  bundleHash?: string;
}

export interface AgentDebugCoreRun extends Omit<CoreDiagnosisRun, 'report'> {
  report: AgentDebugCoreReport | null;
}

export async function lookupAgentDebugEvaluation(
  experimentId: string, caseId: string, resultIds: string[], requestKey: string, expectedInputHash: string,
) {
  const receipt = await diagnosisCoreRequest<{ found: boolean; result?: AgentDebugCoreRun }>('lookup_submission', {
    ...source(experimentId, caseId, resultIds), request_key: coreRequestKey(requestKey), expected_input_hash: expectedInputHash,
  });
  if (receipt.found === false) return undefined;
  if (receipt.found !== true || receipt.result?.generator !== AGENT_DEBUG_GENERATOR) {
    throw new DiagnosisError('无法读取诊断提交记录', 503);
  }
  return receipt.result;
}

export function submitAgentDebugEvaluation(prepared: Awaited<ReturnType<typeof prepareAgentDebugEvaluation>>, requestKey: string) {
  return diagnosisCoreRequest<AgentDebugCoreRun>('submit', {
    ...prepared.body, request_key: coreRequestKey(requestKey), expected_input_hash: prepared.preview.inputHash,
  });
}

export const readAgentDebugCoreRun = (id: string) => diagnosisCoreRequest<AgentDebugCoreRun>('read', { diagnosis_id: id });

export type AgentDebugWorkHandle = {
  diagnosis_id: string;
  attempt_id: string;
  fence: string;
  lease_owner: string;
};

export function agentDebugWorkRequest<T>(action: string, body: Record<string, unknown>) {
  return diagnosisCoreRequest<T>(action, body, requireCoreExperimentContext(), true);
}
