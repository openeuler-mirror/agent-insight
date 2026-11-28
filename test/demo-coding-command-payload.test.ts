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

import { assertPayloadSafe, isWhitelistedAction } from '@/lib/reliability/command-bus';

const valid = {
  sessionId: 'demo_abc123',
  scenario: 'coding',
  step: 'round1',
  runId: 'run_abc123',
  skillName: 'patchCodingAgent',
  skillVersion: 1,
  assetsVersion: 'coding-v1',
};

test('RUN_DEMO_STEP 已加入白名单', () => {
  assert.equal(isWhitelistedAction('RUN_DEMO_STEP'), true);
});

test('合法引用 payload 通过校验', () => {
  assert.doesNotThrow(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid }));
  assert.doesNotThrow(() => assertPayloadSafe('RUN_DEMO_STEP', {
    sessionId: 'demo_abc123', scenario: 'coding', step: 'baseline', runId: 'run_abc123', assetsVersion: 'coding-v1',
  }));
});

test('额外字段、shell 与路径字段被拒绝', () => {
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, command: 'rm -rf /' }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, path: '/tmp/x' }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, nested: { shell: 'sh' } }));
});

test('非法引用与枚举被拒绝', () => {
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, sessionId: 'session' }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, runId: 'run-1' }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, step: 'reset' }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, scenario: 'other' }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, skillName: 'other' }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, skillVersion: 1.5 }));
  assert.throws(() => assertPayloadSafe('RUN_DEMO_STEP', { ...valid, assetsVersion: 'v9' }));
});
