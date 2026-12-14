export interface SimilarityTextRunConfig {
  threshold: number;
}

export const DEFAULT_SIMILARITY_TEXT_RUN_CONFIG: Readonly<SimilarityTextRunConfig> = Object.freeze({ threshold: 80 });

export function normalizeSimilarityTextRunConfig(value: unknown): SimilarityTextRunConfig {
  if (value == null) return { ...DEFAULT_SIMILARITY_TEXT_RUN_CONFIG };
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'threshold')) {
    throw new Error('preset-similarity-text 配置只能包含 threshold');
  }
  const threshold = ('threshold' in value ? value.threshold : undefined) ?? DEFAULT_SIMILARITY_TEXT_RUN_CONFIG.threshold;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    throw new Error('preset-similarity-text.threshold 必须是 0 到 100 之间的数');
  }
  return { threshold: Math.round(threshold) };
}
