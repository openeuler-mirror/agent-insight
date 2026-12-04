import type { BehavioralVerificationSummary, CaseVerdict, VerificationService } from '../interfaces/verification-service';

type MeasuredCase = CaseVerdict & { readonly base: number; readonly cand: number };
const hasScores = (item: CaseVerdict): item is MeasuredCase => item.base !== null && item.cand !== null;
const round = (score: number) => Math.round(score * 10) / 10;

export function summarizeBehavior(perCase: readonly CaseVerdict[], expected: number, reused = 0): BehavioralVerificationSummary {
  const measured = perCase.filter(hasScores);
  const mean = (side: 'base' | 'cand') =>
    measured.length ? round(measured.reduce((total, item) => total + item[side], 0) / measured.length) : null;
  const baseMean = mean('base');
  const candMean = mean('cand');
  const regressions = measured.filter(item => item.delta !== null && item.delta < 0);
  const targetFailures = measured.filter(item => item.targetMet === false);

  return {
    ok: regressions.length === 0 && targetFailures.length === 0,
    baseMean,
    candMean,
    delta: baseMean !== null && candMean !== null ? round(candMean - baseMean) : null,
    perCase,
    targetFailures,
    regressions,
    measured: measured.length,
    reused,
    ...(measured.length !== expected ? { incomplete: `仅完成 ${measured.length}/${expected} 个有效对比，需实验复测` } : {}),
  };
}

export const verificationService: VerificationService = { summarizeBehavior };
