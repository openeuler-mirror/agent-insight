import type { ObservationSpan } from '../trace-service';
import type { ClickHouseHttp } from '../../foundation/storage/adapters/analytical/clickhouse/http';
import type { AnalyticalStore } from '../../foundation/storage';
import type { OperationArgs, OperationResult } from '../../foundation/storage/storage-interfaces/operations';
import type { ObservationOperations as Catalog } from '../application/storage-operations';

export function createObservationProjection(client: ClickHouseHttp): Pick<AnalyticalStore<Catalog>, 'append' | 'query'> {
  return {
    async append<A extends OperationArgs<Catalog, 'analytical-append'>>(...[, context, input]: A) {
      for (let offset = 0; offset < input.spans.length; offset += 1000) {
        const rows = input.spans.slice(offset, offset + 1000).map(span => ({
          project_id: context.projectId, trace_id: span.traceId, span_id: span.spanId,
          receipt_id: input.receiptId, sequence_id: input.sequenceId, span_json: JSON.stringify(span),
        }));
        await client.execute('INSERT INTO observation_spans FORMAT JSONEachRow', {}, rows);
      }
      return undefined as OperationResult<Catalog,A>;
    },
    async query<A extends OperationArgs<Catalog, 'analytical-query'>>(...[, context, input]: A) {
      if (!input.receiptIds.length) return [] as unknown as OperationResult<Catalog,A>;
      // Receipt identifiers come from the transactional publication snapshot.
      const receipts = '[' + input.receiptIds.map(id => "'" + id + "'").join(',') + ']';
      const result = await client.execute(`SELECT argMax(span_json,sequence_id) AS span FROM observation_spans
        WHERE project_id={project:String} AND trace_id IN ({traces:Array(String)}) AND receipt_id IN ({receipts:Array(String)})
        GROUP BY trace_id,span_id ORDER BY trace_id,span_id FORMAT JSONEachRow`, {
        project: context.projectId, traces: '[' + input.traceIds.map(id => "'" + id + "'").join(',') + ']', receipts,
      });
      const spans = result.trim().split('\n').filter(Boolean).map(line => JSON.parse(JSON.parse(line).span) as ObservationSpan);
      return spans as OperationResult<Catalog,A>;
    },
  };
}
