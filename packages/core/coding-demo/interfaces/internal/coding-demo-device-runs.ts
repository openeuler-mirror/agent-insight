import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { DemoAcceptance, DemoRunView } from '../types';

export type DemoFiles = Readonly<Record<string, string>>;

export type DemoRunReceipt =
  | { readonly state: 'processed'; readonly acceptance: DemoAcceptance; readonly traceId: string | null }
  | { readonly state: 'missing' }
  | { readonly state: 'queued' | 'received' | 'failed'; readonly errorCode?: string };

/** The main Coding Demo flow only depends on dispatch, recovery and receipt reads. */
export interface CodingDemoDeviceRuns {
  enqueue(context: WorkspaceContext, sessionId: string, clientId: string, run: DemoRunView,
    files: DemoFiles, skill?: string): Promise<void>;
  ensure(context: WorkspaceContext, sessionId: string, clientId: string, run: DemoRunView,
    files: DemoFiles, skill?: string): Promise<void>;
  result(context: WorkspaceContext, device: string, id: string): Promise<DemoRunReceipt>;
}
