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
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { POST } from '@/app/api/ingest/otel/v1/traces/route';
import { GET } from '@/app/api/observe/data/route';
import { GET as exportTrace } from '@/app/api/observe/traces/export/route';
import { stopCoreCollectorLogs } from '@/lib/storage-core/collector-logs';
import { stopCoreCollectorWorker } from '@/lib/storage-core/collector-worker';
import { startIsolatedControlCore } from './helpers/isolated-control-core';


function attr(key: string, value: string | number) {
  return {
    key,
    value: typeof value === 'number'
      ? { intValue: String(value) }
      : { stringValue: value },
  };
}

test('authenticated AcTrail OTLP events aggregate into a Core execution record', async (context) => {
  const user = 'actrail-owner';
  const core = await startIsolatedControlCore([user], { worker: true });
  context.after(async () => {
    stopCoreCollectorLogs();
    stopCoreCollectorWorker();
    await core.dispose();
  });
  const headers = core.request(user).headers;
  headers.set('content-type', 'application/json');
  const traceId = '00000000000000000000000000000009';
  const requestActionId = 'trace:9:request';
  const responseActionId = 'trace:9:response';
  const body = {
    resourceSpans: [{
      resource: {
        attributes: [
          attr('service.name', 'default-full-monitor-ebpf-on-notify-on'),
          attr('actrail.trace.display_name', 'ingest-test'),
          attr('actrail.trace.id', 9),
        ],
      },
      scopeSpans: [{
        scope: { name: 'actrail.semantic_actions', version: '0.7.1' },
        spans: [
          {
            traceId,
            spanId: 'request',
            parentSpanId: 'call',
            name: 'LLM request test-model',
            startTimeUnixNano: '1000000000',
            endTimeUnixNano: '1000000000',
            attributes: [
              attr('actrail.action.id', requestActionId),
              attr('actrail.action.kind', 'llm.request'),
              attr('actrail.action.status', 'success'),
              attr('actrail.action.completeness', 'complete'),
              attr('llm.request.model', 'test-model'),
              attr('llm.request.message_preview', 'hello from AcTrail'),
            ],
          },
          {
            traceId,
            spanId: 'call',
            name: 'LLM call test-model',
            startTimeUnixNano: '1000000000',
            endTimeUnixNano: '3000000000',
            attributes: [
              attr('actrail.action.id', 'trace:9:call'),
              attr('actrail.action.kind', 'llm.call'),
              attr('actrail.action.status', 'success'),
              attr('actrail.action.completeness', 'complete'),
              attr('llm.call.model', 'test-model'),
              attr('llm.call.request_action_id', requestActionId),
              attr('llm.call.response_action_id', responseActionId),
            ],
          },
          {
            traceId,
            spanId: 'response',
            name: 'LLM response test-model',
            startTimeUnixNano: '1500000000',
            endTimeUnixNano: '3000000000',
            attributes: [
              attr('actrail.action.id', responseActionId),
              attr('actrail.action.kind', 'llm.response'),
              attr('actrail.action.status', 'success'),
              attr('actrail.action.completeness', 'complete'),
              attr('llm.response.model', 'test-model'),
              attr('llm.response.content_text', 'hello accepted'),
              attr('llm.response.prompt_tokens', 4),
              attr('llm.response.completion_tokens', 2),
              attr('llm.response.total_tokens', 6),
            ],
          },
        ],
      }],
    }],
  };

  const response = await POST(new Request('http://localhost/api/ingest/otel/v1/traces', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }));
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.status, 'accepted');
  assert.equal(result.received, 3);
  assert.deepEqual(result.sessions, [traceId]);
  assert.equal('rawCaptured' in result, false);

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const trace = await GET(new Request(`http://localhost/api/observe/data?taskId=${traceId}&includeEvaluations=0`, { headers }));
    if (trace.ok) {
      const [record] = await trace.json();
      if (record) {
        assert.equal(record.user, user);
        assert.equal(record.framework, 'actrail');
        assert.equal(record.query, 'hello from AcTrail');
        assert.equal(record.final_result, 'hello accepted');
        const exported = await exportTrace(new Request(`http://localhost/api/observe/traces/export?executionId=${record.upload_id}`, { headers }));
        assert.equal(exported.status, 200, await exported.clone().text());
        const bundle = await exported.json();
        assert.equal(bundle.executions.find((item: { execution: { id: string } }) => item.execution.id === bundle.rootExecutionId)?.execution.tokens, 6);
        return;
      }
    } else {
      assert.ok([404, 409, 503].includes(trace.status), await trace.text());
    }
    await setTimeout(100);
  }
  assert.fail('AcTrail events did not produce an indexed Core execution');
});
