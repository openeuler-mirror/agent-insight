import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ObservationSpan } from '../../observation/interfaces/trace-service';
import type { DiagnosisAnalyzer, DiagnosisInput, DiagnosisRun as GenericDiagnosisRun, DiagnosisSkillBaseline } from './diagnosis-service';
import type { CaseDiagnosisSnapshot } from './case-diagnosis-service';
import type { Artifacts, RunStatus } from './diagnosis-report';
export type { Artifacts, Candidate, Finding, TraceEvent, ModeNames } from './diagnosis-report';

export const traceDiagnosisAnalyzer = { key: 'diagnosis', version: '2' } as const;
export type TraceDiagnosisArtifact = keyof Artifacts | 'catalog' | 'nodes' | 'candidates' | 'source' | 'activity';
export type TraceDiagnosisPhase = 'prepare' | 'profile' | 'scan' | 'review' | 'verify';
export interface TraceDiagnosisMetadata {
  summary?: { modeNames?: Record<string,string>; title: string; findingCount: number | null; modes: string[]; trace: { timestamp: string; agent?: string; platform?: string } };
  activities?: import('./diagnosis-report').RunActivity[];
  candidateProgress?: import('./diagnosis-report').CandidateProgress[];
  startedAt?: number;
  finishedAt?: number;
  executionId: string;
  anchors: readonly number[];
  status: RunStatus;
  phase: TraceDiagnosisPhase;
  artifacts: Partial<Record<TraceDiagnosisArtifact, ArtifactRef>>;
  updatedAt: string;
}
export interface TraceDiagnosisAnalysisInput {
  traceId: string;
  modelKey?: string;
  spans: readonly ObservationSpan[];
  anchors: readonly number[];
  evaluation?: CaseDiagnosisSnapshot;
  /** Initial candidates already submitted by a completed anomaly scan. */
  savedScan?: import('./diagnosis-plugin-service').DiagnosisJson[];
  activity?(event: import('./diagnosis-report').RunActivity): Promise<void>;
  publish?(phase: TraceDiagnosisPhase, data: Partial<TraceDiagnosisAnalysisResult>): Promise<void>;
}
export interface TraceDiagnosisAnalysisResult { artifacts: Artifacts; nodes: unknown; candidates?: import('./diagnosis-report').Candidate[] }
export interface TraceDiagnosisAnalyzer extends DiagnosisAnalyzer<TraceDiagnosisAnalysisInput, TraceDiagnosisAnalysisResult> {
  readonly ref: typeof traceDiagnosisAnalyzer;
  readonly digest: string;
  catalog(): Promise<Record<string, string>>;
}
export interface TraceDiagnosisSubmission extends DiagnosisInput {
  readonly anchors?: readonly number[];
  readonly executionId?: string;
}
export interface TraceDiagnosisRunService {
  startRun(context: WorkspaceContext, input: TraceDiagnosisSubmission, key: string): Promise<{ id: string }>;
  getRun(context: WorkspaceContext, id: string): Promise<DiagnosisRun>;
  listRuns(context: WorkspaceContext, executionId?: string): Promise<readonly DiagnosisRun[]>;
  deleteRuns(context: WorkspaceContext, ids: readonly string[]): Promise<{ deletedIds: readonly string[] }>;
  stopRun(context: WorkspaceContext, id: string): Promise<DiagnosisRun>;
  getArtifact(context: WorkspaceContext, id: string, artifact: TraceDiagnosisArtifact): Promise<unknown>;
  catalog(context: WorkspaceContext): Promise<Record<string, string>>;
}
export interface TraceDiagnosisReportResult {
  findings: NonNullable<DiagnosisRun['findings']>;
  skills: readonly DiagnosisSkillBaseline[];
}

export type DiagnosisModule = 'evaluation' | 'trace' | 'benchmark' | 'report';

export interface DiagnosisModuleProgress {
  readonly module: DiagnosisModule;
  readonly state: 'running' | 'completed' | 'failed';
  readonly updatedAt?: string;
}


/** Internal result of the standalone Trace analysis implementation. */
export interface TraceDiagnosisRun extends GenericDiagnosisRun {
  readonly diagnosisDetails?: TraceDiagnosisMetadata;
  readonly caseSnapshot?: CaseDiagnosisSnapshot;
  readonly progress?: readonly DiagnosisModuleProgress[];
}
type DiagnosisRun = TraceDiagnosisRun;
