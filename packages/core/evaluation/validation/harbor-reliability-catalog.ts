import type { ReliabilityCatalog } from '../interfaces/harbor-benchmark';
import { benchmarkError } from './benchmark-input';

/** Validate that a loaded reliability catalog has the required structure. */
export function validateReliabilityCatalog(value: unknown): ReliabilityCatalog {
  const catalog = value as ReliabilityCatalog | null | undefined;
  if (typeof catalog?.version !== 'string' || !catalog.version ||
    !Array.isArray(catalog.classes) || !catalog.classes.length ||
    !Array.isArray(catalog.conditions) || !catalog.defaults) {
    throw benchmarkError('RELIABILITY_CATALOG_UNAVAILABLE', 'unavailable', 'Reliability perturbation catalog format is invalid.');
  }
  return catalog;
}
