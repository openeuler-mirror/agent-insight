import type { WorkspaceContext } from '../../foundation/common/context/call-context';

import type { OtlpWireFormat } from './trace-service';

export interface LangfuseTraceIntake {
  authenticate(input: { projectId: string; publicKey: string; secretKey: string; requestId: string }): WorkspaceContext | Promise<WorkspaceContext>;
  ingest(context: WorkspaceContext, content: Uint8Array, wire?: OtlpWireFormat): Promise<{
    status: 'accepted'; received: number; sessions: readonly string[];
  }>;
}

export interface OpenCodeSkillSync {
  listManifest(context: WorkspaceContext): Promise<{ skills: {
    id: string; name: string; version: string; updatedAt: string; downloadUrl: string;
  }[] }>;
  syncVersion(context: WorkspaceContext, ref: { skillId: string; version: string }): Promise<{ success: true; skillId: string; version: string }>;
}
