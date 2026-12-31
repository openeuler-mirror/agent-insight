import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { DiagnosisAnalyzerRef, DiagnosisEvidence, DiagnosisInput, DiagnosisRun, DiagnosisSourceRef, DiagnosisContextSnapshot } from './diagnosis-service';

export const diagnosisProtocolVersion = 1 as const;
export type DiagnosisJson = null | boolean | number | string | DiagnosisJson[] | { [key: string]: DiagnosisJson };
export type DiagnosisOptions = { [key: string]: DiagnosisJson };
/** Deliberately bounded JSON Schema subset; unsupported keywords fail registration. */
export interface DiagnosisOptionsSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  properties?: Record<string, DiagnosisOptionsSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: DiagnosisOptionsSchema;
  enum?: DiagnosisJson[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  maxLength?: number;
}
export interface DiagnosisSchemaRef { type: string; version: string }
export interface DiagnosisPluginDescriptor {
  protocolVersion: 1;
  ref: DiagnosisAnalyzerRef;
  digest: string;
  title: { zh: string; en: string };
  requiredEvidence: readonly string[];
  optionsSchema: DiagnosisOptionsSchema;
  requiresModel: boolean;
  report: DiagnosisSchemaRef & { renderer: string };
}
export interface DiagnosisPluginInput {
  protocolVersion: 1;
  evidence: readonly DiagnosisEvidence[];
  options: DiagnosisOptions;
  executionId?: string;
  modelKey?: string;
  contexts?: readonly DiagnosisContextSnapshot[];
  /** Validated scan artifact loaded by the host from a prior authorized run. */
  savedScan?: DiagnosisJson[];
}
export type DiagnosisStageState = 'running' | 'completed' | 'failed' | 'skipped';
export interface DiagnosisStage { id: string; title: string; state: DiagnosisStageState; updatedAt: string; details?: DiagnosisOptions }
export type DiagnosisReportSection =
  | { type: 'markdown'; title: string; content: string }
  | { type: 'table'; title: string; columns: string[]; rows: DiagnosisJson[][] }
  | { type: 'metrics'; title: string; values: { label: string; value: string | number }[] }
  | { type: 'evidence'; title: string; references: DiagnosisEvidence[] };
export interface DiagnosisPluginResult {
  summary: string;
  findings: NonNullable<DiagnosisRun['findings']>;
  skills?: DiagnosisRun['skills'];
  report: DiagnosisSchemaRef & { renderer: string; sections: DiagnosisReportSection[]; payload?: DiagnosisOptions };
}
export interface DiagnosisArtifactView { artifact: ArtifactRef; visibility: 'progress' | 'final'; schema?: DiagnosisSchemaRef }
export type DiagnosisProgressInput =
  | { type: 'stage'; stageId: string; title: string; state: DiagnosisStageState; details?: DiagnosisOptions }
  | { type: 'activity'; stageId: string; message: string; details?: DiagnosisOptions }
  | { type: 'artifact'; stageId: string; key: string; content: DiagnosisJson; visibility: 'progress' | 'final'; schema?: DiagnosisSchemaRef };
export interface DiagnosisProgressEvent {
  seq: number; at: string; runId: string; requestId: string; analyzer: DiagnosisAnalyzerRef;
  type: DiagnosisProgressInput['type']; stageId: string; message: string; details?: DiagnosisOptions;
}
export interface DiagnosisPluginHost {
  readEvidence(source: DiagnosisEvidence): Promise<unknown>;
  publish(event: DiagnosisProgressInput): Promise<void>;
}
export interface DiagnosisPlugin {
  readonly descriptor: DiagnosisPluginDescriptor;
  readonly supportsSavedScan?: boolean;
  /** Derive missing links for an already published result using only artifacts frozen with this run. */
  restoreLinks?(result: DiagnosisPluginResult, read: (key: string) => Promise<unknown>): Promise<DiagnosisPluginResult | undefined>;
  analyze(context: WorkspaceContext, input: DiagnosisPluginInput, host: DiagnosisPluginHost): Promise<DiagnosisPluginResult>;
}
export interface DiagnosisPluginRegistry {
  list(): readonly DiagnosisPluginDescriptor[];
  get(ref: DiagnosisAnalyzerRef): DiagnosisPlugin | undefined;
}
export interface DiagnosisExecutionBinding { descriptor: DiagnosisPluginDescriptor; modelKey?: string }
export interface DiagnosisRunProtocol {
  version: 1;
  binding: DiagnosisExecutionBinding;
  input: { executionId?: string; options: DiagnosisOptions };
  stages: DiagnosisStage[];
  events: DiagnosisProgressEvent[];
  artifacts: Record<string, DiagnosisArtifactView>;
  result?: DiagnosisPluginResult;
}
export interface DiagnosisCapability { available: boolean; missingEvidence: readonly string[]; code?: string }
export interface DiagnosisSourceSubmission {
  source: DiagnosisSourceRef;
  contexts: readonly DiagnosisContextSnapshot[];
  /** Digest of source selection and preview fingerprint, independent of the current live source. */
  digest: string;
}
export interface DiagnosisPluginSubmission extends DiagnosisInput { protocolVersion?: 1; executionId?: string; options?: DiagnosisOptions }
export interface DiagnosisPluginRunService {
  listAnalyzers(context: WorkspaceContext): Promise<{ defaultAnalyzer: DiagnosisAnalyzerRef; analyzers: readonly DiagnosisPluginDescriptor[] }>;
  startRun(context: WorkspaceContext, input: DiagnosisPluginSubmission, key: string): Promise<{ id: string }>;
  getRun(context: WorkspaceContext, id: string): Promise<DiagnosisRun>;
  listRuns(context: WorkspaceContext, analyzer?: DiagnosisAnalyzerRef): Promise<readonly DiagnosisRun[]>;
  stopRun(context: WorkspaceContext, id: string): Promise<DiagnosisRun>;
  resumeRun?(context: WorkspaceContext, id: string, key: string): Promise<{ id: string }>;
  deleteRuns(context: WorkspaceContext, ids: readonly string[]): Promise<{ deletedIds: readonly string[] }>;
  getArtifact(context: WorkspaceContext, id: string, key: string): Promise<unknown>;
}

/** Trusted Core source adapters use this port; HTTP accepts only public plugin submissions. */
export interface DiagnosisSourceTaskService {
  checkCapability(context: WorkspaceContext, input: DiagnosisPluginSubmission): Promise<DiagnosisCapability>;
  startSourceRun(context: WorkspaceContext, input: DiagnosisPluginSubmission, key: string, origin: DiagnosisSourceSubmission): Promise<{ id: string }>;
  findSourceRun(context: WorkspaceContext, source: DiagnosisSourceRef, key: string, digest: string): Promise<DiagnosisRun | undefined>;
  listSourceRuns(context: WorkspaceContext, source: DiagnosisSourceRef): Promise<readonly DiagnosisRun[]>;
  getRun(context: WorkspaceContext, id: string): Promise<DiagnosisRun>;
}
