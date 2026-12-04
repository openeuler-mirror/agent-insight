import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';

export function observationError(code: string, category: ErrorCategory, safeMessage: string, retryable = false, cause?: unknown) {
  return new ApplicationError({ code, category, safeMessage, retryable }, { cause });
}

export const observationQueryInvalid = () => observationError('OBSERVATION_FILTER_INVALID', 'invalid-input', 'Invalid observation query.');
