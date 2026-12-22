export function formatDurationMs(milliseconds: number | null | undefined, locale?: string): string {
  if (milliseconds == null || !Number.isFinite(milliseconds) || milliseconds < 0) return '—';
  if (milliseconds > 0 && milliseconds < 0.001) return '<' + (0.001).toLocaleString(locale) + 'ms';
  if (milliseconds > 0 && milliseconds < 1) return milliseconds.toLocaleString(locale, { maximumFractionDigits: 3 }) + 'ms';
  if (milliseconds < 1_000) return Math.round(milliseconds).toLocaleString(locale) + 'ms';
  const [unit, scale] = milliseconds < 60_000 ? ['s', 1_000] as const
    : milliseconds < 3_600_000 ? ['m', 60_000] as const : ['h', 3_600_000] as const;
  const value = milliseconds / scale;
  return value.toLocaleString(locale, { maximumFractionDigits: value < 10 ? 2 : 1 }) + unit;
}

export function formatTraceOffset(start: bigint | undefined, executionStart: bigint | undefined) {
  if (start === undefined || executionStart === undefined || start < executionStart) return;
  const ms = Number(start - executionStart) / 1e6;
  if (ms < 1000) return `+${Math.round(ms)}ms`;
  if (ms < 60_000) return `+${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = totalSeconds % 60;
  return '+' + [hours && `${hours}h`, `${minutes}m`, seconds && `${seconds}s`].filter(Boolean).join(' ');
}
