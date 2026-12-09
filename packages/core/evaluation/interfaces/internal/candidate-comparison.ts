import type { SkillFiles } from '../../../optimization/interfaces/skill-optimization-service';
import type { EvaluationValue, EvaluatorRef } from '../evaluation-service';

export interface CandidateSnapshots {
  original: SkillFiles;
  files: SkillFiles;
  originalDigest: string;
  candidateDigest: string;
}

export type CandidateComparisonCase = { input: string; reference: string; id: string; baseOutput?: EvaluationValue; candidateOutput?: EvaluationValue };

export interface BehaviorComparison { cases: readonly CandidateComparisonCase[]; evaluators: readonly EvaluatorRef[]; runtimeVersion?: string; sourceId?: string }
