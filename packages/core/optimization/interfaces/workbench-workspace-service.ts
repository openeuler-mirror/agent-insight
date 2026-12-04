import type { WorkbenchSession } from '../../evaluation/interfaces/workbench-evaluation-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { SkillCandidate, SkillFiles, SkillVersionReceipt } from './skill-optimization-service';

export interface WorkbenchWorkspaceService {
  bind(context: CallContext, id: string, name: string, version: number): Promise<WorkbenchSession>;
  stageUpload(context: CallContext, id: string, name: string, files: SkillFiles): Promise<WorkbenchSession>;
  publish(context: CallContext, id: string, confirmed: boolean): Promise<{
    skill: { name: string }; version: SkillVersionReceipt; session: WorkbenchSession;
  }>;
  getGeneration(context: CallContext, id: string): Promise<{ id: string }>;
  beginGeneration(context: CallContext, id: string): Promise<{ generatorSessionId: string; reused: boolean; session: WorkbenchSession }>;
  syncGeneration(context: CallContext, id: string): Promise<{ kind: 'ready'; session: WorkbenchSession; candidateVersion: number; targetExists: boolean }>;
  getOptimization(context: CallContext, id: string): Promise<{ id: string }>;
  beginOptimization(context: CallContext, id: string): Promise<{ optSessionId: string; reused: boolean; session: WorkbenchSession }>;
  syncOptimization(context: CallContext, id: string, source: {
    kind: 'user' | 'experiment' | 'evaluation'; experimentId?: string;
  }): Promise<{ kind: 'pending_retest'; record: SkillCandidate; session: WorkbenchSession }>;
}
