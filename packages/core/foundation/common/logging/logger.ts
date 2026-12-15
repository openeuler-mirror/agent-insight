export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogFields {
  readonly requestId: string;
  readonly module?: string;
  readonly instanceId?: string;
  readonly errorId?: string;
  readonly code?: string;
  readonly jobId?: string;
  readonly messageId?: string;
}

export interface Logger {
  /** Use a fixed event message and pass dynamic data through the redactor. */
  log(level: LogLevel, message: string, fields: LogFields, details?: unknown): void;
}
