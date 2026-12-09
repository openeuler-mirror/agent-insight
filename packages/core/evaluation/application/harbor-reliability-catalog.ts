import { isEnterpriseEvaluationAgent } from '../../foundation/device-protocol/evaluation-execution';
import type { FrozenReliabilityConfig, ReliabilityCatalog, ReliabilityClass } from '../interfaces/harbor-benchmark';
import { benchmarkError } from '../validation/benchmark-input';
import { reliabilityClassConditions } from './harbor-reliability-slots';

/** Whether the selected Harbor execution target supports reliability perturbation experiments. */
export function supportsHarborReliability(platform: string, agent: string): boolean {
  if (platform === 'opencode') return agent !== 'opencode' && Boolean(agent);
  if (platform === 'xiaoo') return agent === 'xiaoo';
  if (platform === 'openjiuwen' || platform === 'jiuwenswarm' || platform === 'jiuwen') {
    return agent === 'jiuwenswarm' || isEnterpriseEvaluationAgent(agent);
  }
  return false;
}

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

/** Freeze user-selected reliability classes and subtypes against the current catalog. */
export function freezeReliabilityConfig(
  catalog: ReliabilityCatalog,
  classes: unknown,
  subtypes?: unknown,
): FrozenReliabilityConfig {
  const keys = Array.isArray(classes) ? classes.map(String) : [];
  const known = new Map(catalog.classes.map(item => [item.key, item]));
  if (!keys.length || new Set(keys).size !== keys.length || keys.some(key => !known.has(key as ReliabilityClass))) {
    throw benchmarkError('RELIABILITY_CLASS_INVALID', 'invalid-input', 'Select at least one valid reliability perturbation class.');
  }
  const selected = catalog.classes.filter(item => keys.includes(item.key));
  const conditions: Record<string, ReliabilityClass> = {};
  if (subtypes === undefined) {
    for (const item of selected) {
      for (const name of item.defaults) conditions[name] = item.key;
    }
  } else {
    const available = new Map(catalog.conditions.map(item => [item.name, item.class]));
    if (!Array.isArray(subtypes) || new Set(subtypes).size !== subtypes.length ||
      subtypes.some(name => typeof name !== 'string' || !keys.includes(available.get(name) ?? ''))) {
      throw benchmarkError('RELIABILITY_CONDITION_INVALID', 'invalid-input', 'Select valid perturbation subtypes from the enabled classes.');
    }
    const chosen = new Set(subtypes);
    for (const item of selected) {
      const names = reliabilityClassConditions(catalog.conditions, item)
        .filter(name => chosen.has(name) && available.get(name) === item.key);
      if (!names.length) {
        throw benchmarkError('RELIABILITY_CONDITION_INVALID', 'invalid-input', 'Select at least one perturbation subtype for each enabled class.');
      }
      for (const name of names) conditions[name] = item.key;
    }
  }
  return {
    catalogVersion: catalog.version,
    classes: selected.map(item => item.key),
    conditions,
    baselineRepeats: catalog.defaults.baselineRepeats,
    perturbedRepeats: catalog.defaults.perturbedRepeats,
    perturbTools: [...catalog.defaults.perturbTools],
    maxInjections: catalog.defaults.maxInjections,
  };
}
