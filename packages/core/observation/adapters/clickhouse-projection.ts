import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationSpan } from '../trace-service';
import type { ClickHouseHttp } from '../../foundation/storage/adapters/analytical/clickhouse/http';
import type { StorageOperationRegistry } from '../../foundation/storage';
import { createAnalyticalStore } from '../../foundation/storage/operation-host';
import type { ObservationOperations as Catalog } from '../application/storage-operations';

const traceId = /^[0-9a-f]{32}$/;
const receiptId = /^[0-9a-f-]{36}$/;
const spanId = /^[0-9a-f]{16}$/;

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function matches(value: unknown, format: RegExp): value is string {
  return typeof value === 'string' && format.test(value);
}

function invalidProjection(): never {
  throw new ApplicationError({ code: 'TRACE_PROJECTION_INPUT_INVALID', category: 'internal',
    safeMessage: 'Trace 索引操作的数据格式不正确。', retryable: false });
}

export function createObservationProjection(client: ClickHouseHttp, projectId: string) {
  const registry = {
    'observation.project-spans': {
      kind: 'analytical-append', scope: 'workspace',
      parseInput(value) {
        const input = record(value);
        if (!matches(input.receiptId, receiptId) || !matches(input.sequenceId, /^\d+$/) ||
            !matches(input.contentDigest, /^sha256:[0-9a-f]{64}$/) || !Array.isArray(input.spans) ||
            input.spans.some(value => !matches(record(value).traceId, traceId) || !matches(record(value).spanId, spanId))) {
          invalidProjection();
        }
        return { receiptId: input.receiptId, sequenceId: input.sequenceId,
          contentDigest: input.contentDigest, spans: input.spans as ObservationSpan[] };
      },
      handler: {
        contract: { publication: 'explicit', identifyReplay: input => ({
          key: input.receiptId, revision: input.sequenceId, digest: input.contentDigest,
        }) },
        async run(context, input) {
          for (let offset = 0; offset < input.spans.length; offset += 1000) {
            const rows = input.spans.slice(offset, offset + 1000).map(span => ({
              project_id: context.projectId, trace_id: span.traceId, span_id: span.spanId,
              receipt_id: input.receiptId, sequence_id: input.sequenceId, span_json: JSON.stringify(span),
            }));
            await client.execute('INSERT INTO observation_spans FORMAT JSONEachRow', {}, rows);
          }
        },
      },
    },
    'observation.read-spans': {
      kind: 'analytical-query', scope: 'workspace',
      parseInput(value) {
        const input = record(value);
        if (!Array.isArray(input.traceIds) || input.traceIds.some(value => !matches(value, traceId)) ||
            !Array.isArray(input.receiptIds) || input.receiptIds.some(value => !matches(value, receiptId))) invalidProjection();
        return { traceIds: input.traceIds as string[], receiptIds: input.receiptIds as string[] };
      },
      handler: {
        contract: { consistency: 'stable', binding: 'revision' },
        async run(context, input) {
          if (!input.receiptIds.length) return [];
          // Receipt identifiers come from the transactional publication snapshot.
          const receipts = '[' + input.receiptIds.map(id => "'" + id + "'").join(',') + ']';
          const result = await client.execute(`SELECT argMax(span_json,sequence_id) AS span FROM observation_spans
            WHERE project_id={project:String} AND trace_id IN ({traces:Array(String)}) AND receipt_id IN ({receipts:Array(String)})
            GROUP BY trace_id,span_id ORDER BY trace_id,span_id FORMAT JSONEachRow`, {
            project: context.projectId, traces: '[' + input.traceIds.map(id => "'" + id + "'").join(',') + ']', receipts,
          });
          return result.trim().split('\n').filter(Boolean).map(line => JSON.parse(JSON.parse(line).span) as ObservationSpan);
        },
      },
    },
    'observation.related-log-traces': {
      kind: 'analytical-query', scope: 'workspace',
      parseInput(value) {
        const { parentSessionId, excludeTraceId } = record(value);
        if (typeof parentSessionId !== 'string' || !parentSessionId || !matches(excludeTraceId, traceId)) invalidProjection();
        return { parentSessionId, excludeTraceId };
      },
      handler: {
        contract: { consistency: 'stable', binding: 'revision' },
        async run(context, input) {
          const result = await client.execute(`SELECT DISTINCT trace_id FROM observation_spans
            WHERE project_id={project:String} AND trace_id != {exclude:String}
              AND JSONExtractString(span_json,'attributes','agent_insight.framework')='deepseek-harness'
              AND JSONExtractString(span_json,'attributes','agent_insight.source')='otlp-log'
              AND JSONExtractString(span_json,'attributes','session.parent_id')={parent:String}
            ORDER BY trace_id FORMAT JSONEachRow`,
          { project: context.projectId, exclude: input.excludeTraceId, parent: input.parentSessionId });
          return result.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).trace_id as string);
        },
      },
    },
  } satisfies Pick<StorageOperationRegistry<Catalog>, 'observation.project-spans' | 'observation.read-spans' | 'observation.related-log-traces'>;
  return createAnalyticalStore<Catalog>(registry, context => {
    if (!('projectId' in context) || context.projectId !== projectId ||
        !('workspaceId' in context) || context.workspaceId !== projectId) {
      throw new ApplicationError({ code: 'PROJECT_FORBIDDEN', category: 'forbidden',
        safeMessage: '没有该项目的访问权限。', retryable: false });
    }
  });
}
