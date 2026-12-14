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

// Path C 接收端：OTel Collector 把 vLLM 指标经 OTLP 推到这里。
// 归一到与 Path A 相同的 InfraMetricSample，并跑同一诊断内核给出即时 verdict。
// CodeAgent metrics 在解码后、归一化和持久化前按 resource 分区丢弃。

import {isStorageCoreEnabled} from '@/lib/storage-core/mode';
import {coreInfraIngestRejected,hasCoreInfraContext,withCoreInfraIngest} from '@/lib/storage-core/infra';
import { NextResponse } from 'next/server';
import { aggregate, diagnose } from '@/lib/infra/diagnose';
import { ensureInfraMetricsSource, saveSample } from '@/lib/infra/store';
import { partitionCodeAgentOtlpPayload } from '@/lib/ingest/codeagent-otel/detect';
import { readOtelRequestBody, OtlpDecodeError } from '@/lib/ingest/otel/decode';
import { normalizeEndpoint } from '@/lib/ingest/vllm/scrape';
import { normalizeOtlpMetrics } from '@/lib/ingest/vllm/otlp-metrics';
import type { OtlpMetricsPayload } from '@/lib/ingest/vllm/otlp-metrics';
import { decodeOtlpMetricsProto } from '@/lib/ingest/vllm/otlp-proto';

export async function POST(req: Request):Promise<Response> {
  if(isStorageCoreEnabled()&&!hasCoreInfraContext())return withCoreInfraIngest(req,()=>POST(req));
  try {
    if(isStorageCoreEnabled()&&coreInfraIngestRejected()){
      return NextResponse.json({error:'Collector authentication required'},{status:401});
    }
    const contentType = req.headers.get('content-type') || '';
    const raw = await readOtelRequestBody(req, 'metrics');

    let body: OtlpMetricsPayload;
    if (contentType.includes('application/json')) {
      try {
        body = JSON.parse(Buffer.from(raw).toString('utf8'));
      } catch (decodeErr) {
        console.warn('[vLLM OTel Metrics] JSON decode failed:', decodeErr instanceof Error ? decodeErr.message : decodeErr);
        return NextResponse.json({ error: 'Invalid OTLP/JSON metrics payload' }, { status: 400 });
      }
    } else {
      // OTLP/HTTP 默认 application/x-protobuf；缺省/其它也按 protobuf 尝试解码。
      try {
        body = decodeOtlpMetricsProto(raw);
      } catch (decodeErr) {
        console.warn('[vLLM OTel Metrics] protobuf decode failed:', decodeErr instanceof Error ? decodeErr.message : decodeErr);
        return NextResponse.json(
          { error: 'Body 既非合法 OTLP/JSON 也非合法 OTLP/protobuf' },
          { status: 415 },
        );
      }
    }

    const codeAgentPartition = partitionCodeAgentOtlpPayload(body, 'metrics');
    if (codeAgentPartition.codeAgentResourceCount > 0 && !codeAgentPartition.hasRemainingResources) {
      return NextResponse.json({
        status: 'accepted',
        framework: 'codeagent',
        ignored: true,
        ignoredResourceMetrics: codeAgentPartition.codeAgentResourceCount,
      });
    }
    body = codeAgentPartition.remainingBody;

    const sample = normalizeOtlpMetrics(body, { tsMs: Date.now() });
    const diag = diagnose(aggregate(sample));

    // 持久化（best-effort）：优先挂到推送携带的真实源；DB 故障不影响 ack。
    let attachedTo: string | null = null;
    try {
      let endpoint: string | null = null;
      if (sample.target && sample.target.startsWith('http')) {
        try { endpoint = normalizeEndpoint(sample.target); } catch { endpoint = null; }
      }
      const src=await ensureInfraMetricsSource(endpoint,sample.model);
      await saveSample(src.id, sample);
      attachedTo = src.endpoint;
    } catch (persistErr) {
      console.error('[vLLM OTel Metrics] persist skipped:', persistErr instanceof Error ? persistErr.message : persistErr);
    }

    return NextResponse.json({
      status: 'accepted',
      model: sample.model,
      endpoint: sample.target,
      attachedTo,
      metrics: {
        gauges: Object.keys(sample.gauges).length,
        counters: Object.keys(sample.counters).length,
        histograms: Object.keys(sample.histograms).length,
      },
      verdict: diag.verdict,
      bottleneck: diag.bottleneck,
      ...(codeAgentPartition.codeAgentResourceCount > 0 ? {
        ignored: { codeagent: { resourceMetrics: codeAgentPartition.codeAgentResourceCount } },
      } : {}),
    });
  } catch (err) {
    if (err instanceof OtlpDecodeError) {
      return NextResponse.json({ status: 'error', error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('[vLLM OTel Metrics] Handler Error:', message);
    return NextResponse.json({ status: 'error', message }, { status: 500 });
  }
}

export async function OPTIONS():Promise<Response> {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-witty-api-key, baggage, traceparent, tracestate',
    },
  });
}
