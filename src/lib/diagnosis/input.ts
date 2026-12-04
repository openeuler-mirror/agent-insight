import { contentHash, DiagnosisError, type DiagnosisSkill, type DiagnosisSnapshot } from '@/lib/diagnosis/contracts';
import type { TraceBundleV1 } from '@/lib/trace-transfer';

export interface AgentDebugInput {
  evaluation?: Omit<DiagnosisSnapshot, 'interactions' | 'skills'>;
  skills: DiagnosisSkill[];
}

export function evaluationPreview(snapshot: DiagnosisSnapshot, bundle: TraceBundleV1) {
  const selected = bundle.executions.find(node => node.execution.id === snapshot.execution.id);
  // Core enriches its evidence DTO; repeated source previews and bundle_hash bind the original export.
  if (!selected) {
    throw new DiagnosisError('执行轨迹已变化，请重新确认输入', 409);
  }
  const trace = { ...bundle, exportedAt: undefined };
  return {
    inputHash: contentHash({ snapshot, trace, generator: 'agent-debug' }),
    snapshot: { ...snapshot, interactions: undefined, interactionCount: snapshot.interactions.length },
  };
}
