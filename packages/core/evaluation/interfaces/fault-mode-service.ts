import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { BenchmarkFaultMode } from './benchmark-service';

export interface FaultModeService {
  list(context: WorkspaceContext, platform?: string): Promise<{ registryVersion: string; items: BenchmarkFaultMode[] }>;
}
