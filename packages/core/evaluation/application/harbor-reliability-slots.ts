import type { ReliabilitySlot } from '../interfaces/harbor-benchmark';

/** Default subtypes come first, followed by remaining subtypes in catalog order. */
export function reliabilityClassConditions(
  conditions: readonly { name: string; class: string }[],
  group: { key: string; defaults: readonly string[] },
): string[] {
  const names = conditions.filter(item => item.class === group.key).map(item => item.name);
  return [...new Set([...group.defaults, ...names])];
}

/** Expand one dataset case into ordered reliability slots: normal repeats first, then each condition. */
export function reliabilitySlots(
  config: { baselineRepeats: number; perturbedRepeats: number },
  conditions: readonly string[],
): ReliabilitySlot[] {
  const slots: ReliabilitySlot[] = [];
  for (let repeat = 1; repeat <= config.baselineRepeats; repeat++) slots.push({ condition: 'normal', repeat });
  for (const condition of conditions) {
    for (let repeat = 1; repeat <= config.perturbedRepeats; repeat++) slots.push({ condition, repeat });
  }
  return slots;
}

/** Build a stable per-slot case identifier from dataset case, condition, and repeat number. */
export function slotCaseId(datasetCaseId: string, condition: string, repeat: number): string {
  return `${datasetCaseId}:${condition}:${repeat}`;
}
