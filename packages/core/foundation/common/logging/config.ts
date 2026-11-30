import type { LoggingPolicy } from './rotation';
import type { LogLevel } from './logger';

export function loggingConfig(): LoggingPolicy {
  const minLevel = process.env.OBS_LOG_LEVEL ?? 'warn';
  if (!['debug', 'info', 'warn', 'error'].includes(minLevel)) throw new Error('Invalid OBS_LOG_LEVEL');
  const directory = process.env.OBS_LOG_DIRECTORY;
  if (!directory) return { minLevel: minLevel as LogLevel, destination: { kind: 'stdout' } };

  function configInteger(name: string, fallback: number, minimum = 1) {
    const value = Number(process.env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error('Invalid ' + name);
    return value;
  }
  return { minLevel: minLevel as LogLevel, destination: {
    kind: 'file', directory, maxFileBytes: configInteger('OBS_LOG_MAX_FILE_BYTES', 8 * 1024 ** 2, 1024),
    maxTotalBytes: configInteger('OBS_LOG_MAX_TOTAL_BYTES', 128 * 1024 ** 2), retentionDays: configInteger('OBS_LOG_RETENTION_DAYS', 7),
  } };
}
