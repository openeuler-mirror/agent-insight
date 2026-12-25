import { createUiError } from '../../../../i18n/client-message';
import type { DatasetVersion } from './evaluation';
import type { TriggerItemInput } from './specialized-evaluation';

export function importTriggerJson(source: string): TriggerItemInput[] {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw createUiError("web.errors.triggerSetImport.triggerUploadFormat", "WEB_TRIGGER_UPLOAD_FORMAT");
  }
  const items = Array.isArray(value) ? value : value && typeof value === 'object' && 'items' in value ? value.items : undefined;
  if (!Array.isArray(items)) throw createUiError("web.errors.triggerSetImport.triggerUploadFormat.2", "WEB_TRIGGER_UPLOAD_FORMAT");

  const result = items.flatMap((item: unknown): TriggerItemInput[] => {
    if (!item || typeof item !== 'object' || !('query' in item) || typeof item.query !== 'string' || !item.query.trim()) return [];
    return [{
      query: item.query.trim(),
      shouldTrigger: 'shouldTrigger' in item && Boolean(item.shouldTrigger),
      ...('id' in item && typeof item.id === 'string' && item.id.trim() ? { id: item.id.trim() } : {}),
      ...('rationale' in item && typeof item.rationale === 'string' && item.rationale.trim() ? { rationale: item.rationale.trim() } : {}),
      source: 'user-added',
    }];
  });
  if (!result.length) throw createUiError("web.errors.triggerSetImport.triggerUploadEmpty", "WEB_TRIGGER_UPLOAD_EMPTY");
  return result;
}

export function datasetTriggerCases(
  cases: DatasetVersion['cases'], existing: TriggerItemInput[], selected: ReadonlySet<string>,
): TriggerItemInput[] {
  const seen = new Set(existing.map(item => item.query.trim()).filter(Boolean));
  return cases.flatMap(item => {
    const query = item.input.trim();
    if (!selected.has(item.id) || !query || seen.has(query)) return [];
    seen.add(query);
    return [{ query, shouldTrigger: true, source: 'user-added', ...(item.evaluationFocus ? { rationale: item.evaluationFocus } : {}) }];
  });
}
