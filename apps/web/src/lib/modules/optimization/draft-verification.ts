export interface OptimizationDraftVerification {
  restoredPaths: string[];
  missingReferences: string[];
  blockingFindings: number;
}

export function isDraftVerification(value: unknown): value is OptimizationDraftVerification {
  const verification = value as Partial<OptimizationDraftVerification> | null;
  return Boolean(verification && typeof verification.blockingFindings === 'number' &&
    Number.isSafeInteger(verification.blockingFindings) && verification.blockingFindings >= 0 &&
    Array.isArray(verification.restoredPaths) && verification.restoredPaths.every(path => typeof path === 'string') &&
    Array.isArray(verification.missingReferences) && verification.missingReferences.every(path => typeof path === 'string'));
}
