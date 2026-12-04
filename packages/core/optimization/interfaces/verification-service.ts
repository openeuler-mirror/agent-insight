export interface CaseVerdict {
  readonly caseId: string;
  readonly base: number | null;
  readonly cand: number | null;
  readonly delta: number | null;
  readonly reason: string;
  readonly targetMet?: boolean;
}

export interface BehavioralVerificationSummary {
  /** Whether any measured case regressed or failed its target. Check incomplete before publishing. */
  readonly ok: boolean;
  readonly baseMean: number | null;
  readonly candMean: number | null;
  readonly delta: number | null;
  readonly perCase: readonly CaseVerdict[];
  readonly targetFailures: readonly CaseVerdict[];
  readonly regressions: readonly CaseVerdict[];
  readonly measured: number;
  readonly reused: number;
  readonly incomplete?: string;
}

export interface VerificationService {
  summarizeBehavior(perCase: readonly CaseVerdict[], expected: number, reused?: number): BehavioralVerificationSummary;
}
