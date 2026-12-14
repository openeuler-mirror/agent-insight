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

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();

function read(relativePath: string): string {
  return readFileSync(join(root, relativePath), 'utf8');
}

test('trace and Goal Plus pages refresh while the browser tab is visible', () => {
  const tracePage = read('src/app/(main)/trace/page.tsx');
  const goalList = read('src/app/(main)/goal-plus/page.tsx');
  const goalDetail = read('src/app/(main)/goal-plus/[goalId]/page.tsx');

  for (const source of [tracePage, goalList, goalDetail]) {
    assert.match(source, /document\.visibilityState === ['"]visible['"]/);
    assert.match(source, /window\.setInterval\(refreshWhenVisible,/);
    assert.match(source, /document\.addEventListener\(['"]visibilitychange['"], refreshWhenVisible\)/);
    assert.match(source, /document\.removeEventListener\(['"]visibilitychange['"], refreshWhenVisible\)/);
  }
  assert.match(tracePage, /cache: ['"]no-store['"]/);
  assert.match(tracePage, /collapseGoalPlusWorkers=1/);
  assert.match(goalList, /GOAL_PLUS_REFRESH_MS = 5_000/);
  assert.match(goalDetail, /GOAL_PLUS_REFRESH_MS = 5_000/);
});

test('TraceDrawer silently refreshes an open trace and keeps its tree identity stable', () => {
  const drawer = read('src/components/observe/TraceDrawer.tsx');
  const traceView = read('src/components/observe/AgentTraceView.tsx');

  assert.match(drawer, /TRACE_DRAWER_REFRESH_MS = 5_000/);
  assert.match(drawer, /window\.setInterval\(refreshWhenVisible, TRACE_DRAWER_REFRESH_MS\)/);
  assert.match(drawer, /key=\{taskId\}/);
  assert.match(drawer, /traceIdentity=\{taskId\}/);
  assert.match(traceView, /const sameStableTrace =/);
  assert.match(traceView, /incoming\._payloadDeferred && loaded && !loaded\._payloadDeferred/);
});


test('latest list request clears loading even when a silent refresh supersedes initial loading', () => {
  const source = read('src/app/(main)/trace/page.tsx');
  const effect = source.slice(source.indexOf('const requestId = ++listRequestIdRef.current;'));
  const finalizer = effect.match(/\.finally\(\(\) => \{([\s\S]*?)\}\);/);
  assert.ok(finalizer, 'list request must settle loading');
  const settle = new Function('listRequestIdRef', 'listRequestPendingRef', 'requestId', 'silentRefresh', 'setLoading', 'listRetryKeyRef', finalizer[1]);
  let loading = true;
  const latest = { current: 2 };
  const pending = { current: true };
  const retryKey = { current: 'current-page' as string | null };
  const setLoading = (value: boolean) => { loading = value; };
  settle(latest, pending, 1, false, setLoading, retryKey);
  assert.equal(loading, true, 'stale request must not settle the current request');
  assert.equal(pending.current, true, 'stale request must not permit another polling request');
  assert.equal(retryKey.current, 'current-page', 'stale request must not unlock an active manual retry');
  settle(latest, pending, 2, true, setLoading, retryKey);
  assert.equal(loading, false, 'replacement silent request must release the loading indicator');
  assert.equal(pending.current, false, 'the current request must permit subsequent polling');
  assert.equal(retryKey.current, null);
});
