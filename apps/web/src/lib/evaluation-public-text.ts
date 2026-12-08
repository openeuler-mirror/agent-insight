export function evaluationPublicText(value: string): string {
  return value
    .replace(/\bHarbor(?:\s+(?:Hub|Trial))?\b/gi, 'Benchmark')
    .replace(/(\b|_)HARBOR(?=_|$)/gi, '$1BENCHMARK');
}
