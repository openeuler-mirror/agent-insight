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

import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import otlpRoot from '@opentelemetry/otlp-transformer/build/src/generated/root';

export type OtlpSignal = 'traces' | 'logs' | 'metrics';

export type DecodedOtlpRequest = {
  body: any;
  rawBody: Uint8Array;
  contentType: string;
  encoding: 'json' | 'protobuf';
};

export class OtlpDecodeError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'OtlpDecodeError';
    this.status = status;
  }
}

const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

const toObjectOptions = {
  longs: String,
  enums: String,
  bytes: Array,
  defaults: false,
  arrays: true,
  objects: true,
};

const traceRequestType = (otlpRoot as any).opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest;
const gunzipAsync = promisify(gunzip);

function isJsonContentType(contentType: string): boolean {
  return contentType.toLowerCase().includes('application/json');
}

function isProtobufContentType(contentType: string): boolean {
  const value = contentType.toLowerCase();
  return value.includes('application/x-protobuf') || value.includes('application/protobuf');
}

function positiveIntegerEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function maxBodyBytes(): number {
  return positiveIntegerEnv('AGENT_INSIGHT_OTEL_INGEST_MAX_BODY_BYTES', DEFAULT_MAX_BODY_BYTES);
}

function maxDecompressedBytes(): number {
  return positiveIntegerEnv(
    'AGENT_INSIGHT_OTEL_INGEST_MAX_DECOMPRESSED_BYTES',
    DEFAULT_MAX_DECOMPRESSED_BYTES,
  );
}

async function readLimitedBody(req: Request, limit: number): Promise<Uint8Array> {
  const declaredLength = Number(req.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    throw new OtlpDecodeError(413, `OTLP request body exceeds the ${limit}-byte limit`);
  }
  if (!req.body) return new Uint8Array();

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new OtlpDecodeError(413, `OTLP request body exceeds the ${limit}-byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export type OtelRequestBytes = {
  rawBody: Uint8Array;
  payload: Uint8Array;
  contentEncoding: 'identity' | 'gzip';
};

function mib(bytes: number): string {
  return Number.isInteger(bytes / (1024 * 1024))
    ? `${bytes / (1024 * 1024)} MiB`
    : `${bytes} bytes`;
}

export async function readOtelRequestBytes(
  req: Request,
  signal: OtlpSignal,
): Promise<OtelRequestBytes> {
  const contentEncoding = String(req.headers.get('content-encoding') || '')
    .trim()
    .toLowerCase() || 'identity';
  if (contentEncoding && contentEncoding !== 'identity' && contentEncoding !== 'gzip') {
    throw new OtlpDecodeError(
      415,
      `Unsupported OTLP ${signal} content encoding. Use gzip or identity.`,
    );
  }

  const wireBody = await readLimitedBody(req, maxBodyBytes());
  const gzip = contentEncoding === 'gzip'
    || (contentEncoding === 'identity' && wireBody[0] === 0x1f && wireBody[1] === 0x8b);
  if (!gzip) {
    return { rawBody: wireBody, payload: wireBody, contentEncoding: 'identity' };
  }

  try {
    const payload = new Uint8Array(
      await gunzipAsync(wireBody, { maxOutputLength: maxDecompressedBytes() }),
    );
    return { rawBody: wireBody, payload, contentEncoding: 'gzip' };
  } catch (err: unknown) {
    const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
    if (code === 'ERR_BUFFER_TOO_LARGE') {
      throw new OtlpDecodeError(
        413,
        `Decompressed OTLP ${signal} payload exceeds ${mib(maxDecompressedBytes())}`,
      );
    }
    throw new OtlpDecodeError(400, `Invalid OTLP ${signal} gzip payload`);
  }
}

export async function readOtelRequestBody(
  req: Request,
  signal: OtlpSignal = 'traces',
): Promise<Uint8Array> {
  return (await readOtelRequestBytes(req, signal)).payload;
}

function bytesToHex(value: any): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return Buffer.from(value).toString('hex');
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  return undefined;
}

function normalizeSpanIdentityBytes(span: any): void {
  if (!span || typeof span !== 'object') return;
  for (const key of ['traceId', 'spanId', 'parentSpanId']) {
    const hex = bytesToHex(span[key]);
    if (hex !== undefined) span[key] = hex;
  }

  for (const link of Array.isArray(span.links) ? span.links : []) {
    const traceId = bytesToHex(link?.traceId);
    const spanId = bytesToHex(link?.spanId);
    if (traceId !== undefined) link.traceId = traceId;
    if (spanId !== undefined) link.spanId = spanId;
  }
}

function normalizeTraceRequestObject(body: any): any {
  for (const resourceSpan of Array.isArray(body?.resourceSpans) ? body.resourceSpans : []) {
    const scopeSpans = Array.isArray(resourceSpan?.scopeSpans) ? resourceSpan.scopeSpans : [];
    for (const scopeSpan of scopeSpans) {
      for (const span of Array.isArray(scopeSpan?.spans) ? scopeSpan.spans : []) {
        normalizeSpanIdentityBytes(span);
      }
    }
  }
  return body;
}

export function decodeOtlpProtobufBody(data: Uint8Array, signal: OtlpSignal): any {
  try {
    if (signal === 'traces') {
      const decoded = traceRequestType.decode(data);
      const body = traceRequestType.toObject(decoded, toObjectOptions);
      return normalizeTraceRequestObject(body);
    }
  } catch (err: any) {
    throw new OtlpDecodeError(400, `Invalid OTLP ${signal} protobuf payload: ${err?.message || 'decode failed'}`);
  }

  throw new OtlpDecodeError(415, `OTLP ${signal} protobuf is not supported`);
}

export async function decodeOtlpRequestWithRaw(
  req: Request,
  signal: OtlpSignal,
): Promise<DecodedOtlpRequest> {
  const contentType = req.headers.get('content-type') || '';
  if (!isJsonContentType(contentType) && !isProtobufContentType(contentType)) {
    throw new OtlpDecodeError(
      415,
      `Unsupported OTLP ${signal} content type: ${contentType || '<missing>'}. Use application/json or application/x-protobuf.`,
    );
  }
  if (signal !== 'traces' && isProtobufContentType(contentType)) {
    throw new OtlpDecodeError(415, `OTLP ${signal} protobuf is not supported`);
  }
  const { rawBody, payload } = await readOtelRequestBytes(req, signal);

  if (isJsonContentType(contentType)) {
    try {
      return {
        body: JSON.parse(Buffer.from(payload).toString('utf8')),
        rawBody,
        contentType,
        encoding: 'json',
      };
    } catch (err: any) {
      throw new OtlpDecodeError(400, `Invalid OTLP ${signal} JSON payload: ${err?.message || 'parse failed'}`);
    }
  }

  if (isProtobufContentType(contentType)) {
    return {
      body: decodeOtlpProtobufBody(payload, signal),
      rawBody,
      contentType,
      encoding: 'protobuf',
    };
  }

  throw new OtlpDecodeError(415, `Unsupported OTLP ${signal} content type: ${contentType}`);
}

export async function decodeOtlpRequest(req: Request, signal: OtlpSignal): Promise<any> {
  return (await decodeOtlpRequestWithRaw(req, signal)).body;
}
