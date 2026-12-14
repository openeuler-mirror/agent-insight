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

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSkillDiff } from '@/lib/demo/coding/skill-diff';

test('Skill 对比标记新增与删除行', () => {
  const before = '# v1\n只改 src/orders.js\n';
  const after = '# v2\n先跑全量验收\n读取 README 契约\n';
  const result = buildSkillDiff(before, after);
  assert.equal(result.removed, 2);
  assert.equal(result.added, 3);
  const removed = result.lines.filter(line => line.kind === 'removed').map(line => line.text);
  const added = result.lines.filter(line => line.kind === 'added').map(line => line.text);
  assert.deepEqual(removed, ['# v1', '只改 src/orders.js']);
  assert.deepEqual(added, ['# v2', '先跑全量验收', '读取 README 契约']);
});

test('相同内容返回无变化的上下文行', () => {
  const content = 'line one\nline two';
  const result = buildSkillDiff(content, content);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.lines.map(line => line.text), ['line one', 'line two']);
});
