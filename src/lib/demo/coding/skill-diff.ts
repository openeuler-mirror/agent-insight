/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { diffLines } from 'diff';

export type SkillDiffKind = 'context' | 'added' | 'removed';

export interface SkillDiffLine {
  kind: SkillDiffKind;
  text: string;
}

export interface SkillDiffResult {
  lines: SkillDiffLine[];
  added: number;
  removed: number;
}

function splitLines(value: string): string[] {
  const text = value.endsWith('\n') ? value.slice(0, -1) : value;
  return text ? text.split('\n') : [];
}

export interface SkillSplitDiffResult {
  before: SkillDiffLine[];
  after: SkillDiffLine[];
  added: number;
  removed: number;
}

// 左右分栏：删除行只出现在左侧，新增行只出现在右侧，上下文两边都显示。
export function buildSkillSplitDiff(before: string, after: string): SkillSplitDiffResult {
  const left: SkillDiffLine[] = [];
  const right: SkillDiffLine[] = [];
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const count = part.count ?? splitLines(part.value).length;
    if (part.added) added += count;
    if (part.removed) removed += count;
    for (const text of splitLines(part.value)) {
      if (part.added) right.push({ kind: 'added', text });
      else if (part.removed) left.push({ kind: 'removed', text });
      else {
        left.push({ kind: 'context', text });
        right.push({ kind: 'context', text });
      }
    }
  }
  return { before: left, after: right, added, removed };
}

export function buildSkillDiff(before: string, after: string): SkillDiffResult {
  const lines: SkillDiffLine[] = [];
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const kind: SkillDiffKind = part.added ? 'added' : part.removed ? 'removed' : 'context';
    if (part.added) added += part.count ?? splitLines(part.value).length;
    if (part.removed) removed += part.count ?? splitLines(part.value).length;
    for (const text of splitLines(part.value)) lines.push({ kind, text });
  }
  return { lines, added, removed };
}
