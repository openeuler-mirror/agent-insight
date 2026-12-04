export function selectSkillForEvaluation<T extends { name: string }>(items: readonly T[], name: string, requested?: T): T | undefined {
  if (!name) return items[0];
  return items.find(item => item.name === name) ?? (requested?.name === name ? requested : undefined);
}

export function skillEvaluationHref(name: string, version: number | undefined, showStatic: boolean): string {
  if (!name.trim()) return '/skill-workbench';

  const query = new URLSearchParams({ skill: name });
  if (version !== undefined) query.set('version', String(version));
  if (showStatic) query.set('view', 'static');
  return '/skill-eval?' + query;
}
