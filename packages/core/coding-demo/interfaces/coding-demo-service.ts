import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DemoComparison, DemoReadiness, DemoSessionView, DemoSkillComparison, DemoStep } from './types';

export type DemoAction =
  | { type: 'run' | 'confirm' | 'skip'; step: DemoStep }
  | { type: 'reset'; deleteTraces: boolean; confirm: boolean };

export interface DemoView {
  session: DemoSessionView | null;
  readiness: DemoReadiness;
  comparison?: DemoComparison;
  skills?: DemoSkillComparison;
}

export interface CodingDemoService {
  current(context: WorkspaceContext): Promise<DemoView>;
  createSession(context: WorkspaceContext, clientId?: string): Promise<DemoView>;
  apply(context: WorkspaceContext, id: string, action: DemoAction): Promise<DemoView>;
  refresh(context: WorkspaceContext, id: string): Promise<DemoView>;
}
