import type { Translate } from '../i18n/messages';

export function evaluationPublicText(value: string): string {
  return value
    .replace(/\bHarbor(?:\s+(?:Hub|Trial))?\b/gi, 'Benchmark')
    .replace(/(\b|_)HARBOR(?=_|$)/gi, '$1BENCHMARK');
}

export function evaluationFailureMessage(code: string, fallback: string, t: Translate): string {
  return code === 'VERIFIER_RAW_DOWNLOAD_FAILED'
    ? t('evaluation.benchmarkResultView.verifierRawDownloadFailed')
    : evaluationPublicText(fallback);
}
