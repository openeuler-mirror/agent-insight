import type { ErrorCategory } from '../common/errors/error-code';
import { ApplicationError } from '../common/errors/runtime';

export function commandError(code: string, category: ErrorCategory, message: string): ApplicationError {
  return new ApplicationError({ code, category, safeMessage: message, retryable: false });
}
