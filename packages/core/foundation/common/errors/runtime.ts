import { randomUUID } from 'node:crypto';
import type { AppError, ErrorReporter } from './app-error';
import type { ErrorCategory, ErrorDefinition } from './error-code';
import type { Logger } from '../logging/logger';

const unexpected: ErrorDefinition = {
  code: 'INTERNAL_ERROR', category: 'internal', safeMessage: '服务暂时无法处理此请求。', retryable: false,
};

export class ApplicationError extends Error implements AppError {
  readonly definition: ErrorDefinition;

  constructor(definition: ErrorDefinition, options?: ErrorOptions) {
    super(definition.safeMessage, options);
    this.name = 'ApplicationError';
    this.definition = definition;
  }
}

export function createErrorReporter(logger: Logger): ErrorReporter {
  return {
    capture(error, context) {
      const definition = error instanceof ApplicationError ? error.definition : unexpected;
      const errorId = randomUUID();
      const { code, category, retryable } = definition;
      const status = httpStatusForError(category);
      logger.log(status >= 500 ? 'error' : 'warn', 'Request failed', { ...context, errorId, code }, { error, httpStatus: status });
      return { category, response: { code, error_id: errorId, request_id: context.requestId, message: definition.safeMessage, retryable } };
    },
  };
}

const statusByCategory: Record<ErrorCategory, number> = {
  'invalid-input': 400, unauthenticated: 401, forbidden: 403, 'not-found': 404,
  conflict: 409, gone: 410, 'payload-too-large': 413, 'unsupported-media': 415, 'invalid-content': 422,
  capacity: 429, 'unsupported-operation': 501, 'upstream-failure': 502, unavailable: 503, internal: 500,
};

export function httpStatusForError(category: ErrorCategory): number {
  return statusByCategory[category];
}
