import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { CaseDiagnosisSnapshot, CaseDiagnosisTarget } from '../case-diagnosis-service';
import type { DiagnosisEvidence, DiagnosisInput, DiagnosisRunService, DiagnosisSkillBaseline } from '../diagnosis-service';
import type { CaseDiagnosisRecords } from './case-diagnosis-records';
import type { TraceDiagnosisRun as DiagnosisRun, DiagnosisModule } from '../trace-diagnosis-run-service';
import type { RecordedDiagnosisSkill } from '../trace-skill-evidence';
export type { RecordedDiagnosisSkill } from '../trace-skill-evidence';

export type TraceDiagnosisFinding = NonNullable<DiagnosisRun['findings']>[number];

export type ReportDiagnosisProgress = (module: DiagnosisModule, state: 'running' | 'completed') => Promise<void>;

export type ReadDiagnosisSkillDigest = (context: WorkspaceContext, name: string, version: number, contentSha256?: string) => Promise<string | undefined>;

export type AnalyzeTrace = (context: WorkspaceContext, evidence: readonly DiagnosisEvidence[],
  caseFindings?: readonly TraceDiagnosisFinding[], caseSnapshot?: CaseDiagnosisTarget, progress?: ReportDiagnosisProgress,
) => Promise<{ findings: TraceDiagnosisFinding[]; report: ArtifactRef; skills: RecordedDiagnosisSkill[] }>;

export type AnalyzeDiagnosisRun = (context: WorkspaceContext, id: string, input: DiagnosisInput,
  caseSnapshot?: CaseDiagnosisSnapshot, reportProgress?: ReportDiagnosisProgress) => Promise<DiagnosisRun>;

export interface DiagnosisOptimizationEvidence {
  requiresTeamRetest?: true;
  findings: string[];
  recordedFindings: {
    index: number;
    explanation: string;
    skill: DiagnosisSkillBaseline;
    code: string;
    evidence: readonly DiagnosisEvidence[];
  }[];
  sourceExperimentId: string | undefined;
}

export interface TraceDiagnosisRecords extends DiagnosisRunService, CaseDiagnosisRecords {
  matchesRunId(id: string): boolean;
  analyzeRun: AnalyzeDiagnosisRun;
  readOptimizationSource(context: WorkspaceContext, id: string): Promise<DiagnosisOptimizationEvidence>;
}
