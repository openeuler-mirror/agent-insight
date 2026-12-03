export function formatDurationMs(milliseconds: number | null | undefined, locale?: string): string {
  if (milliseconds == null || !Number.isFinite(milliseconds) || milliseconds < 0) return '—';
  if (milliseconds < 1_000) return Math.round(milliseconds).toLocaleString(locale) + 'ms';
  const [unit, scale] = milliseconds < 60_000 ? ['s', 1_000] as const
    : milliseconds < 3_600_000 ? ['m', 60_000] as const : ['h', 3_600_000] as const;
  const value = milliseconds / scale;
  return value.toLocaleString(locale, { maximumFractionDigits: value < 10 ? 2 : 1 }) + unit;
}
