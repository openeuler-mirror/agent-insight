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
import { withSessionCancellation } from '../src/lib/engine/general-agent/session-cancellation';

test('a chat timeout waits for remote execution to stop before reporting failure', async () => {
  const timeout = Object.assign(new Error('chat timed out'), { code: 'AGENT_TIMEOUT' });
  let acknowledge!: (confirmed: boolean) => void;
  let notifyStopping!: () => void;
  const stopping = new Promise<void>(resolve => { notifyStopping = resolve; });
  let settled = false;
  const operation = withSessionCancellation(undefined, () => {
    notifyStopping();
    return new Promise<boolean>(resolve => { acknowledge = resolve; });
  }, async () => { throw timeout; });
  const rejected = assert.rejects(operation, error => error === timeout).then(() => { settled = true; });
  await stopping;
  assert.equal(settled, false);
  acknowledge(true);
  await rejected;
});

test('a timeout whose remote execution cannot be stopped reports an unconfirmed stop', async () => {
  await assert.rejects(withSessionCancellation(undefined, async () => false, async () => {
    throw Object.assign(new Error('chat timed out'), { code: 'AGENT_TIMEOUT' });
  }), { code: 'AGENT_STOP_UNCONFIRMED' });
});

test('a caller cancellation followed by chat rejection sends one remote stop', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled');
  let calls = 0;
  await assert.rejects(withSessionCancellation(controller.signal, async () => { calls++; return true; }, async () => {
    controller.abort(reason);
    throw reason;
  }), error => error === reason);
  assert.equal(calls, 1);
});
