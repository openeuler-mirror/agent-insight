export function selectSkillForEvaluation<T extends { name: string }>(items: readonly T[], name: string, requested?: T): T | undefined {
  if (!name) return items[0];
  return items.find(item => item.name === name) ?? (requested?.name === name ? requested : undefined);
}

export function skillEvaluationHref(name: string, version: number | undefined, showStatic: boolean): string {
  const query = new URLSearchParams();
  if (name) query.set('skill', name);
  if (version !== undefined) query.set('version', String(version));
  if (showStatic) query.set('view', 'static');
  return '/skill-eval' + (query.size ? '?' + query : '');
}
