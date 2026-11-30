import type { ErrorCategory } from '../foundation/common/errors/error-code';
import { ApplicationError } from '../foundation/common/errors/runtime';

export const maxDatasetBytes = 2 * 1024 * 1024;

export function datasetError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}
