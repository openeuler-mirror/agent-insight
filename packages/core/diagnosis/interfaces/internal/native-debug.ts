import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { ArtifactStore } from '../../../foundation/storage';
import type { ExecutionArchiveService } from '../../../observation/interfaces/execution-archive-service';
import type { ObservationExecutionProjection } from '../../../observation/interfaces/observation-browser-service';
import type { ObservationService } from '../../../observation/interfaces/trace-service';
import type { SkillFlow } from '../../../optimization/interfaces/skill-optimization-service';
import type { TraceDiagnosisRecords, StoredNativeDebugJob } from './trace-diagnosis-records';
import type { ReadDiagnosisSkillDigest } from './trace-diagnostics';

export interface NativeDebugModel {
  (context: WorkspaceContext, prompt: string): Promise<{ text: string; modelLabel?: string } | undefined>;
}

export interface NativeDebugReporter {
  (error: unknown, context: WorkspaceContext, jobId?: string): ApiError;
}

export interface ReadDebugSkill {
  (context: WorkspaceContext, name: string, version?: number): Promise<{ content: string; skill?: { digest: string } }>;
}

export type ExecuteNativeDebugJob = (context: WorkspaceContext, job: StoredNativeDebugJob) => Promise<unknown>;

export interface NativeTraceDiagnosisOptions {
  records: TraceDiagnosisRecords;
  observation: Pick<ObservationService, 'getTraceDetail' | 'freeze'>;
  archive: Pick<ExecutionArchiveService, 'reliability'>;
  executionProjection: ObservationExecutionProjection;
  artifacts: ArtifactStore;
  readSkill: ReadDebugSkill;
  readSkillDigest?: ReadDiagnosisSkillDigest;
  complete?: NativeDebugModel;
  instructions?: string;
  alignmentModel?(context: WorkspaceContext): Promise<NativeDebugModel | undefined>;
  extractWorkflow?(context: WorkspaceContext, content: string, model: NativeDebugModel): Promise<Extract<SkillFlow, { parsed: true }> | undefined>;
  reportError: NativeDebugReporter;
}

export interface NativeDebugWorkbenchOptions {
  records: TraceDiagnosisRecords;
  readSkill: ReadDebugSkill;
  run?(context: WorkspaceContext, prompt: string): Promise<{
    text: string; traceId?: string; sessionId?: string; tokenUsage?: number;
  }>;
  complete?: NativeDebugModel;
  reportError: NativeDebugReporter;
}
