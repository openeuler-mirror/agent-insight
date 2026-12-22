import type { LoggingPolicy } from './rotation';
import type { LogLevel } from './logger';

export function loggingConfig(): LoggingPolicy {
  const minLevel = (process.env.LOG_LEVEL ?? 'warn').trim().toLowerCase();
  if (!['debug', 'info', 'warn', 'error'].includes(minLevel)) throw new Error('Invalid LOG_LEVEL');
  const directory = process.env.PLATFORM_LOG_DIRECTORY;
  if (!directory) return { minLevel: minLevel as LogLevel, destination: { kind: 'stdout' } };

  function configInteger(name: string, fallback: number, minimum = 1) {
    const value = Number(process.env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error('Invalid ' + name);
    return value;
  }
  return { minLevel: minLevel as LogLevel, destination: {
    kind: 'file', directory, maxFileBytes: configInteger('LOG_MAX_FILE_BYTES', 8 * 1024 ** 2, 1024),
    maxTotalBytes: configInteger('LOG_MAX_TOTAL_BYTES', 128 * 1024 ** 2), retentionDays: configInteger('LOG_RETENTION_DAYS', 7),
  } };
}
