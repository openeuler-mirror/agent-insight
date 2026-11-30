// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

export type ReliabilitySlot = { condition: string; repeat: number };

/** 默认小类在前，其余小类沿用目录顺序。 */
export function reliabilityClassConditions(
  conditions: readonly { name: string; class: string }[],
  group: { key: string; defaults: readonly string[] },
): string[] {
  const names = conditions.filter(item => item.class === group.key).map(item => item.name);
  return [...new Set([...group.defaults, ...names])];
}

/** 将一道题展开为实际运行顺序，包括正常对照与各小类的重复。 */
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
