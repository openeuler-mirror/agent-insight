import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { randomUUID } from 'node:crypto';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { backfillInProgress } from '../application/evaluation-routing-backfill';
import type { RoutingBackfillRepository } from '../interfaces/internal/evaluation-routing-backfill';
import { requestError } from '../validation/evaluation-request-input';
import type { BackfillRoutingRequest, RoutingBackfill } from '../interfaces/evaluation-configuration-service';

type Operation = WorkspaceContext & { key: string };
type Lease = Operation & { token: string };
const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const operation = owner + ' AND operation_key=$4';
const expires = 'clock_timestamp()+($7::integer*interval \'1 millisecond\')';
const active = operation + ' AND lease_token=$5 AND result_json IS NULL AND lease_until>clock_timestamp()';
const projectValues = (input: WorkspaceContext) => [input.projectId, input.workspaceId, input.principalId];
const operationValues = (input: Operation) => [...projectValues(input), input.key];
const leaseValues = (input: Lease) => [...operationValues(input), input.token];

const reserve = statement<'write', Lease & { digest: string; leaseMs: number }, never>('write', 'evaluation.routing-backfill.claim',
  `INSERT INTO evaluation_configuration_backfills AS current
    (project_id,workspace_id,owner_id,operation_key,lease_token,request_digest,lease_until)
    VALUES ($1,$2,$3,$4,$5,$6,${expires})
    ON CONFLICT (project_id,workspace_id,owner_id,operation_key) DO UPDATE
      SET lease_token=excluded.lease_token,lease_until=excluded.lease_until
    WHERE current.request_digest=excluded.request_digest AND current.result_json IS NULL
      AND current.lease_until<=clock_timestamp()`,
  input => [...leaseValues(input), input.digest, input.leaseMs], {
    sql: `INSERT INTO evaluation_configuration_backfills (project_id,workspace_id,owner_id,operation_key,lease_token,request_digest,lease_until) VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+($7::integer*interval '1 millisecond'))`,
    onDuplicate: `UPDATE evaluation_configuration_backfills
      SET lease_token=$5,lease_until=TIMESTAMPADD(MICROSECOND,$7*1000,CURRENT_TIMESTAMP(6))
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND operation_key=$4 AND request_digest=$6 AND result_json IS NULL AND lease_until<=CURRENT_TIMESTAMP(6)`
  });
const readOperation = statement<'read', Operation, { request_digest: string; result_json: string | null }>(
  'read', 'evaluation.routing-backfill.receipt',
  'SELECT request_digest,result_json FROM evaluation_configuration_backfills WHERE ' + operation, operationValues);
const lockOperation = statement<'lock', Lease, { lease_token: string }>('lock', 'evaluation.routing-backfill.lock',
  'SELECT lease_token FROM evaluation_configuration_backfills WHERE ' + active, leaseValues);
const extendLease = statement<'write', Lease & { leaseMs: number }, never>('write', 'evaluation.routing-backfill.renew',
  "UPDATE evaluation_configuration_backfills SET lease_until=clock_timestamp()+($6::integer*interval '1 millisecond') WHERE " + active,
  input => [...leaseValues(input), input.leaseMs]);
const expireLease = statement<'write', Lease, never>('write', 'evaluation.routing-backfill.abandon',
  'UPDATE evaluation_configuration_backfills SET lease_until=clock_timestamp() WHERE ' + active, leaseValues);
const saveReceipt = statement<'write', Lease & { result: RoutingBackfill }, never>('write', 'evaluation.routing-backfill.finish',
  'UPDATE evaluation_configuration_backfills SET result_json=$6 WHERE ' + active, input => [...leaseValues(input), JSON.stringify(input.result)]);

type CandidateRow = { owner_id: string; config_json: string; configuration_id: string; query: string; total: number };
const candidates = statement<'read', WorkspaceContext & BackfillRoutingRequest, CandidateRow>('read', 'evaluation.routing-backfill.candidates',
  `WITH configs AS (
      SELECT owner_id,position,configuration_id,config_json,config_json::jsonb AS config
      FROM evaluation_configurations WHERE project_id=$1 AND workspace_id=$2 AND ($4::boolean OR owner_id=$3)
    )
    SELECT owner_id,configuration_id,config_json,trim(config->>'query') AS query,count(*) OVER()::integer AS total
    FROM configs
    WHERE config->>'datasetType' IN ('routing','combined') AND COALESCE(trim(config->>'query'),'')<>''
      AND config->>'parseStatus'<>'parsing'
      AND ($5::boolean OR COALESCE(trim(config->>'routingIntent'),'')='' OR COALESCE(jsonb_array_length(config->'routingAnchors'),0)=0)
    ORDER BY owner_id,position,configuration_id LIMIT $6`,
  input => [...projectValues(input), input.allUsers, input.includeCompleted, input.limit]);
const saveSignature = statement<'write', WorkspaceContext & { id: string; json: string; after: string }, never>(
  'write', 'evaluation.routing-backfill.signature',
  'UPDATE evaluation_configurations SET config_json=$6 WHERE ' + owner + ' AND configuration_id=$4 AND config_json=$5',
  input => [...projectValues(input), input.id, input.json, input.after]);

export function createPostgresRoutingBackfill(runner: TransactionRunner<WorkspaceContext>): RoutingBackfillRepository {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.routing-backfill');
  const claimOperation = storage.transaction('claim', async (db, context, key: string, digest: string, leaseMs: number) => {
    const values = { ...context, key };
    const token = randomUUID();
    if ((await db.execute(reserve, { ...values, token, digest, leaseMs })).affectedRows) return { token };
    const [current] = await db.query(readOperation, values);
    if (current?.request_digest !== digest) throw requestError('EVALUATION_CONFIG_OPERATION_CONFLICT', 'conflict',
      'This idempotency key belongs to a different evaluation configuration request.');
    if (current.result_json) return { result: JSON.parse(current.result_json) as RoutingBackfill };
    throw backfillInProgress();
  });
  const renewOperation = storage.transaction('renew',
    async (db, context, key: string, token: string, leaseMs: number) =>
      !!(await db.execute(extendLease, { ...context, key, token, leaseMs })).affectedRows);
  const abandonOperation = storage.transaction('abandon',
    async (db, context, key: string, token: string) => { await db.execute(expireLease, { ...context, key, token }); });
  const candidatesOperation = storage.snapshot('candidates', async (db, context, options: BackfillRoutingRequest) => {
    const rows = await db.query(candidates, { ...context, ...options });
    return { count: rows[0]?.total ?? 0,
      items: rows.map(row => ({ owner: row.owner_id, id: row.configuration_id, query: row.query, json: row.config_json })) };
  });
  const finishOperation = storage.transaction('finish',
    async (
      db, context,
      key: string,
      token: string,
      rows: Parameters<RoutingBackfillRepository['finish']>[4],
      conflict: () => ApiError,
      count: number,
    ) => {
      const values = { ...context, key, token };
      if (!(await db.lockRows(lockOperation, values, 'exclusive')).length) throw backfillInProgress();
      const results: RoutingBackfill['results'][number][] = [];
      for (const { candidate, result } of rows) {
        if (result.status === 'failed') {
          results.push(result);
          continue;
        }
        const after = JSON.stringify({ ...JSON.parse(candidate.json), routingIntent: result.intent, routingAnchors: result.anchors });
        const saved = await db.execute(saveSignature, { ...context, principalId: candidate.owner, id: candidate.id, json: candidate.json, after });
        results.push(saved.affectedRows ? result : { status: 'failed', id: result.id, query: result.query, error: conflict() });
      }
      const updated = results.filter(result => result.status === 'updated').length;
      const result = { processed: results.length, updated, failed: results.length - updated, remainingEstimate: Math.max(0, count - results.length), results };
      if (!(await db.execute(saveReceipt, { ...values, result })).affectedRows) throw backfillInProgress();
      return result;
    });

  return {
    claim: claimOperation,
    renew: renewOperation,
    async abandon(context, key, token) {
      await abandonOperation(context, key, token);
    },
    candidates: candidatesOperation,
    finish(context, key, token, count, rows, conflict) {
      return finishOperation(context, key, token, rows, conflict, count);
    },
  };
}
