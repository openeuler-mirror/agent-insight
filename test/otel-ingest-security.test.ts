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
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

import { drainCoreCollectorLogs, stopCoreCollectorLogs } from '@/lib/storage-core/collector-logs';
import { stopCoreCollectorWorker } from '@/lib/storage-core/collector-worker';
import { collectorPrivate, resolveCollectorRequest } from '@/lib/storage-core/collector-entry';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const PolicyEnv = [
  'AGENT_INSIGHT_DEFAULT_INGEST_USER',
  'AGENT_INSIGHT_ALLOW_ANONYMOUS_INGEST',
  'AGENT_INSIGHT_OTEL_INGEST_MAX_BODY_BYTES',
  'AGENT_INSIGHT_OTEL_INGEST_MAX_DECOMPRESSED_BYTES',
  'AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE',
] as const;

function attr(key: string, value: string) {
  return { key, value: { stringValue: value } };
}

function logRecord(name: string, sessionId: string, extra: Record<string, string> = {}) {
  return {
    body: { stringValue: `claude_code.${name}` },
    attributes: [
      attr('event.name', name),
      attr('event.timestamp', '2026-12-04T00:00:00.000Z'),
      attr('session.id', sessionId),
      ...Object.entries(extra).map(([key, value]) => attr(key, value)),
    ],
  };
}

function logBody(victim: string, sessionId = 'security-log-session') {
  return {
    resourceLogs: [{
      resource: {
        attributes: [
          attr('service.name', 'claude-code'),
          attr('user.id', victim),
          attr('user.email', victim),
        ],
      },
      scopeLogs: [{
        logRecords: [
          logRecord('user_prompt', sessionId, { prompt: 'security test', 'user.id': victim }),
          logRecord('api_response_body', sessionId, {
            body: JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: 'accepted' }] }),
          }),
        ],
      }],
    }],
  };
}

function harnessLogBody() {
  return {
    resourceLogs: [{
      resource: { attributes: [attr('service.name', 'deepseek-harness')] },
      scopeLogs: [],
    }],
  };
}

function autoGenTraceBody() {
  return {
    resourceSpans: [{
      resource: { attributes: [attr('service.name', 'autogen')] },
      scopeSpans: [{
        spans: [{
          traceId: 'a'.repeat(32),
          spanId: 'b'.repeat(16),
          name: 'autogen',
          startTimeUnixNano: '1764806400000000000',
          endTimeUnixNano: '1764806401000000000',
          attributes: [
            attr('agent.insight.framework', 'autogen'),
            attr('session.id', 'security-autogen-session'),
          ],
        }],
      }],
    }],
  };
}

function metricsCodeAgentBody() {
  return {
    resourceMetrics: [{
      resource: { attributes: [attr('service.name', 'CodeAgentOC')] },
      scopeMetrics: [],
    }],
  };
}

function request(url: string, body: unknown, headers: HeadersInit = {}) {
  const selected = new Headers(headers);
  if (!selected.has('content-type')) selected.set('content-type', 'application/json');
  return new Request(url, {
    method: 'POST',
    headers: selected,
    body: typeof body === 'string' || body instanceof Uint8Array ? body as BodyInit : JSON.stringify(body),
  });
}

async function waitForSession(identity: Awaited<ReturnType<typeof resolveCollectorRequest>>, sessionId: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await drainCoreCollectorLogs();
    const rows = await collectorPrivate(identity, 'query_sessions', {
      references: [sessionId],
      limit: 2,
    }).catch((error: { status?: number }) => {
      if (error.status === 503) return [];
      throw error;
    });
    const row = rows.find((value: { session_json?: string | null }) => value.session_json);
    if (row) {
      const session = JSON.parse(row.session_json!);
      if (session && typeof session === 'object') return session;
    }
    await setTimeout(50);
  }
  assert.fail(`Session ${sessionId} was not indexed`);
}

test('OTLP Core ingress enforces identity, strict collectors and bounded bodies', async t => {
  const previous = new Map<string, string | undefined>();
  for (const name of PolicyEnv) {
    previous.set(name, process.env[name]);
    delete process.env[name];
  }

  const core = await startIsolatedControlCore(['alice'], { worker: true });
  t.after(async () => {
    stopCoreCollectorLogs();
    stopCoreCollectorWorker();
    await core.dispose();
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const { POST: postLogs } = await import('@/app/api/ingest/otel/v1/logs/route');
  const { POST: postTraces } = await import('@/app/api/ingest/otel/v1/traces/route');
  const { POST: postMetrics } = await import('@/app/api/ingest/otel/v1/metrics/route');

  const invalid = await postLogs(request(
    'http://localhost/api/ingest/otel/v1/logs',
    '{"resourceLogs":',
    { 'x-witty-api-key': 'invalid-key' },
  ));
  assert.equal(
    invalid.status,
    401,
    `an explicit invalid key must fail before body decoding: ${await invalid.clone().text()}`,
  );

  const missing = await postLogs(request(
    'http://localhost/api/ingest/otel/v1/logs',
    logBody('victim@example.invalid'),
  ));
  assert.equal(missing.status, 401);

  const mapping = path.join(core.root, 'identities.json');
  await writeFile(mapping, JSON.stringify({
    version: 1,
    core_origin: core.origin,
    bindings: [{
      legacy_username: 'alice',
      legacy_api_key_sha256: '0'.repeat(64),
      principal_id: 'alice',
      workspace_id: 'alice',
      credential: core.tokens.alice,
    }],
  }), { mode: 0o600 });
  process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE = mapping;
  process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER = 'alice';
  const shared = await postLogs(request(
    'http://localhost/api/ingest/otel/v1/logs',
    logBody('victim@example.invalid'),
  ));
  assert.equal(shared.status, 200, await shared.clone().text());

  const auth = new Headers(core.request('alice').headers);
  const identity = await resolveCollectorRequest(request(
    'http://localhost/api/ingest/otel/v1/logs',
    {},
    auth,
  ), 'snapshot');
  const session = await waitForSession(identity, 'security-log-session');
  assert.equal(session.user, 'alice');

  const harness = await postLogs(request(
    'http://localhost/api/ingest/otel/v1/logs',
    harnessLogBody(),
  ));
  assert.equal(harness.status, 401, 'Harness cannot use the configured shared owner');

  const autoGen = await postTraces(request(
    'http://localhost/api/ingest/otel/v1/traces',
    autoGenTraceBody(),
  ));
  assert.equal(autoGen.status, 401, 'AutoGen cannot use the configured shared owner');

  delete process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER;
  process.env.AGENT_INSIGHT_OTEL_INGEST_MAX_BODY_BYTES = '128';
  const oversized = await postLogs(request(
    'http://localhost/api/ingest/otel/v1/logs',
    { resourceLogs: [], padding: 'x'.repeat(256) },
    auth,
  ));
  assert.equal(oversized.status, 413);

  process.env.AGENT_INSIGHT_OTEL_INGEST_MAX_DECOMPRESSED_BYTES = '64';
  const bomb = await postLogs(request(
    'http://localhost/api/ingest/otel/v1/logs',
    gzipSync(JSON.stringify({ resourceLogs: [], padding: 'x'.repeat(512) })),
    { ...Object.fromEntries(auth), 'content-encoding': 'gzip' },
  ));
  assert.equal(bomb.status, 413);

  const oversizedMetrics = await postMetrics(request(
    'http://localhost/api/ingest/otel/v1/metrics',
    { resourceMetrics: [], padding: 'x'.repeat(256) },
    auth,
  ));
  assert.equal(oversizedMetrics.status, 413);
  delete process.env.AGENT_INSIGHT_OTEL_INGEST_MAX_BODY_BYTES;
  delete process.env.AGENT_INSIGHT_OTEL_INGEST_MAX_DECOMPRESSED_BYTES;

  const acceptedMetrics = await postMetrics(request(
    'http://localhost/api/ingest/otel/v1/metrics',
    metricsCodeAgentBody(),
    auth,
  ));
  assert.equal(acceptedMetrics.status, 200);
  assert.equal((await acceptedMetrics.json()).ignored, true);

  process.env.AGENT_INSIGHT_ALLOW_ANONYMOUS_INGEST = '1';
  const anonymousMetrics = await postMetrics(request(
    'http://localhost/api/ingest/otel/v1/metrics',
    metricsCodeAgentBody(),
  ));
  assert.equal(anonymousMetrics.status, 401, 'Core mode requires a verified ingest owner');
});
