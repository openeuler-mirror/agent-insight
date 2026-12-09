import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';

export type DebugStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export type DebugSeverity = 'low' | 'medium' | 'high';
export type AnalysisMode = 'compare' | 'dynamic';

export interface DebugJob {
  readonly id: string;
  readonly status: DebugStatus;
  readonly ranAt?: string;
  readonly error?: ApiError;
}

export interface DebugProgressRef {
  readonly traceStepIndex: number;
  readonly spanId: string;
}

export interface DebugProgress {
  readonly runId: string;
  readonly events: readonly {
    readonly seq: number;
    readonly at: string;
    readonly title: string;
    readonly summary: string;
    readonly state: string;
    readonly module?: string;
    readonly kind?: 'task' | 'tool' | 'evidence' | 'analysis' | 'stage';
    readonly refs?: readonly DebugProgressRef[];
  }[];
}

interface DebugEvidence {
  readonly summary: string;
  readonly severity: DebugSeverity;
  readonly facts: readonly string[];
  readonly mechanism: string;
  readonly faultChain: readonly string[];
  readonly anchors: readonly {
    readonly traceStepIndex?: number;
    readonly traceNodeLabel?: string;
    readonly anchorId?: string;
    readonly sourceInteractionIndex?: number;
    readonly note?: string;
    readonly spanId?: string;
  }[];
  readonly correctionGuidance: string;
  readonly confidence?: number;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface DebugFinding {
  readonly id: string;
  readonly severity: DebugSeverity;
  readonly summary: string;
  readonly evidence: string;
  readonly correctionGuidance: string;
  readonly confidence?: number;
  readonly supplementalEvidence?: readonly DebugEvidence[];
}

export interface TraceDiagnosisReport {
  readonly executionId: string;
  readonly generatedAt: string;
  readonly interactionHash: string;
  readonly modelLabel?: string;
  readonly skippedReason?: string;
  readonly rootCause: {
    readonly criticalModule: string;
    readonly criticalErrorType: string;
    readonly summary: string;
    readonly evidence: string;
    readonly correctionGuidance: string;
  } | null;
  readonly findings: readonly DebugFinding[];
  readonly detectorFindings?: readonly DebugFinding[];
  readonly issues: readonly {
    readonly id: string; readonly module: string; readonly step: number;
    readonly errorType: string; readonly severity: DebugSeverity; readonly evidence: string;
    readonly reasoning: string; readonly spanId?: string;
  }[];
  readonly phase1Grid?: readonly {
    readonly step: number; readonly module: string; readonly errorDetected: boolean;
    readonly errorType: string; readonly evidence: string; readonly reasoning: string; readonly spanId?: string;
  }[];
  readonly stepRecords?: readonly {
    readonly step: number; readonly title: string; readonly inputContext: string;
    readonly agentOutput: string; readonly environmentResponse: string; readonly spanId?: string;
  }[];
  readonly stats: {
    readonly stepCount: number; readonly candidateWindowCount: number; readonly issueCount: number;
    readonly llmCallCount: number; readonly durationMs: number;
  };
}

export interface SkillsReview {
  readonly status: DebugStatus;
  readonly generatedAt?: string;
  readonly reasonText?: string;
  readonly keyActionResults: readonly {
    readonly actionId: string; readonly actionContent: string;
    readonly coverage: 'covered' | 'partial' | 'missing' | 'not_applicable'; readonly severity: DebugSeverity;
    readonly traceComparisonAnalysis: string; readonly skillImprovementSuggestion: string;
  }[];
  readonly skillSuggestions: readonly {
    readonly category: string; readonly severity: DebugSeverity; readonly summary: string;
    readonly evidence: string; readonly improvementSuggestion: string;
  }[];
}

interface TaskEnvelope {
  readonly row: DebugJob | null;
  readonly progress?: DebugProgress | null;
  readonly cached?: boolean;
}

export interface DebugResult extends TaskEnvelope {
  readonly report: TraceDiagnosisReport | null;
}

export interface SkillsResult extends TaskEnvelope {
  readonly skillsAnalysis: SkillsReview | null;
}

export type AnalysisMatch = { readonly analyzed: false } | {
  readonly analyzed: true;
  readonly mode: AnalysisMode;
  readonly usedSkillName?: string;
  readonly usedSkillVersion?: number;
  readonly interactionCount: number;
  readonly currentInteractionCount?: number;
  readonly hasUpdate?: boolean;
  readonly matchedAt?: string;
  readonly analysisText?: string;
  readonly match?: Readonly<Record<string, unknown>>;
  readonly attribution?: Readonly<Record<string, unknown>>;
  readonly flowJson?: string;
  readonly extractedSteps?: string;
  readonly staticMermaid?: string;
  readonly dynamicMermaid?: string;
};

type DiagnosisArtifact = Pick<ArtifactRef, 'id' | 'revision' | 'digest'>;

interface DiagnosisEvidence {
  readonly artifact: DiagnosisArtifact;
  readonly traceId?: string;
}

export interface ImportedDebugDiagnosis {
  readonly id: string;
  readonly state: 'completed';
  readonly report: DiagnosisArtifact;
  readonly debugReport?: TraceDiagnosisReport;
  readonly debugProgress?: DebugProgress;
  readonly analyzer: { readonly key: string; readonly version: string };
  readonly evidence: readonly DiagnosisEvidence[];
  readonly skills?: readonly import('./diagnosis-service').DiagnosisSkillBaseline[];
  readonly findings: readonly {
    readonly code: string;
    readonly explanation: string;
    readonly evidence: readonly DiagnosisEvidence[];
    readonly skill?: import('./diagnosis-service').DiagnosisSkillBaseline;
  }[];
}

export interface StartDebugTask {
  readonly force: boolean;
  readonly key: string;
}

export interface TraceDiagnosisService {
  getDebug(context: WorkspaceContext, executionId: string): Promise<DebugResult>;
  submitDebug(context: WorkspaceContext, executionId: string, input: StartDebugTask): Promise<DebugResult>;
  deleteDebug(context: WorkspaceContext, executionId: string): Promise<void>;
  getSkills(context: WorkspaceContext, executionId: string): Promise<SkillsResult>;
  submitSkills(context: WorkspaceContext, executionId: string, input: StartDebugTask): Promise<SkillsResult>;
  getAnalysisMatch(context: WorkspaceContext, executionId: string): Promise<AnalysisMatch>;
  runAnalysisMatch(context: WorkspaceContext, executionId: string, mode: AnalysisMode): Promise<AnalysisMatch>;
  importReport(context: WorkspaceContext, executionId: string, generatedAt: string): Promise<{ readonly runId: string }>;
  getImportedDiagnosis(context: WorkspaceContext, runId: string): Promise<ImportedDebugDiagnosis>;
}
