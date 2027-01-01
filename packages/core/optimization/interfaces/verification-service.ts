/**
 * Defines the contract that summarizes the behavioral verification of a Skill candidate.
 *
 * @packageDocumentation
 */
export interface CaseVerdict {
  /** Test case that the verdict belongs to. */
  readonly caseId: string;
  /** Score of the baseline for the case; `null` when the case was not measured on the baseline. */
  readonly base: number | null;
  /** Score of the candidate for the case; `null` when the case was not measured on the candidate. */
  readonly cand: number | null;
  /** Score change of the candidate against the baseline. */
  readonly delta: number | null;
  /** Explanation of the verdict. */
  readonly reason: string;
  /** `false` when the case missed its target; absent when the case reached it or has no target. */
  readonly targetMet?: boolean;
}

/**
 * Aggregated result of a behavioral verification.
 */
export interface BehavioralVerificationSummary {
  /** Whether any measured case regressed or failed its target. Check incomplete before publishing. */
  readonly ok: boolean;
  /** Mean baseline score over the measured cases, rounded to one decimal; `null` when no case was measured. */
  readonly baseMean: number | null;
  /** Mean candidate score over the measured cases, rounded to one decimal; `null` when no case was measured. */
  readonly candMean: number | null;
  /** `candMean` minus `baseMean`, rounded to one decimal; `null` when no case was measured. */
  readonly delta: number | null;
  /** Every verdict that was passed in. */
  readonly perCase: readonly CaseVerdict[];
  /** Measured cases whose `targetMet` is `false`. */
  readonly targetFailures: readonly CaseVerdict[];
  /** Measured cases whose `delta` is below zero. */
  readonly regressions: readonly CaseVerdict[];
  /** Number of cases that were measured on both versions. */
  readonly measured: number;
  /** Number of comparisons that were reused instead of being measured; zero by default. */
  readonly reused: number;
  /** Present when fewer cases were measured than expected; holds the explanation. */
  readonly incomplete?: string;
}

/**
 * Summarizes the behavioral verification of a Skill candidate.
 *
 * @remarks
 * Caller: not called by production code in this repository at present; only unit tests use it.
 */
export interface VerificationService {
  /**
   * Summarizes the verdicts of a behavioral verification.
   *
   * @param perCase - verdicts of the individual test cases
   * @param expected - number of test cases that the verification was meant to measure
   * @param reused - number of comparisons that were reused instead of being measured; zero when absent
   * @returns the summary; `ok` is `true` when no case regressed and no case missed its target, regardless of `incomplete`
   * @example
   * ```ts
   * import type { VerificationService } from './verification-service';
   *
   * declare const service: VerificationService;
   *
   * const summary = service.summarizeBehavior([
   *   { caseId: 'case-1', base: 0.6, cand: 0.9, delta: 0.3, reason: 'improved' },
   * ], 2, 1);
   * console.log(summary.ok, summary.incomplete);
   * ```
   */
  summarizeBehavior(perCase: readonly CaseVerdict[], expected: number, reused?: number): BehavioralVerificationSummary;
}
