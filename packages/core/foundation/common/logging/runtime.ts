import type { LogLevel, Logger } from './logger';
import type { LogRedactor } from './redaction';
import type { LoggingPolicy } from './rotation';
import { createFileLogWriter } from './file-logs';
import { createLogRedactor } from './safe-log-details';

const priority: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function cleanMessage(message: string): string {
  return message.replace(/\b(bearer|basic)\s+[\w+/=.-]+/giu, '$1 [REDACTED]')
    .replace(/\b(token|password|secret|api[_-]?key)\s*[:=]\s*\S+/giu, '$1=[REDACTED]')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 512);
}

export function createLogger(policy: LoggingPolicy, redactor: LogRedactor = createLogRedactor()): Logger {
  const writeFile = policy.destination.kind === 'file' ? createFileLogWriter(policy.destination) : undefined;
  const maxBytes = policy.destination.kind === 'file' ? policy.destination.maxFileBytes : Infinity;
  return {
    log(level, message, fields, details) {
      if (priority[level] < priority[policy.minLevel]) return;
      const time = new Date().toISOString();
      const safeMessage = cleanMessage(message);
      let line = `${JSON.stringify({
        time, level, message: safeMessage, request_id: fields.requestId, instance_id: fields.instanceId,
        error_id: fields.errorId, module: fields.module, code: fields.code, job_id: fields.jobId,
        message_id: fields.messageId, details: redactor.redact(details),
      })}\n`;
      if (Buffer.byteLength(line) > maxBytes) {
        line = `${JSON.stringify({
          time, level, message: safeMessage.slice(0, 64), request_id: fields.requestId, instance_id: fields.instanceId,
          error_id: fields.errorId, module: fields.module, code: fields.code, details_truncated: true,
        })}\n`;
      }
      if (writeFile) {
        try {
          writeFile(line);
          return;
        } catch {
          // Keep the error ID searchable if the file destination becomes unavailable.
        }
      }
      process.stdout.write(line);
    },
  };
}
