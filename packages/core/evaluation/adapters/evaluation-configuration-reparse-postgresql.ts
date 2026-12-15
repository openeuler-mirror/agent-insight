import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { ConfigurationReparseRepository, ParseClaim } from '../interfaces/internal/evaluation-configuration-reparse';
import { requestError } from '../validation/evaluation-request-input';
import type { EvaluationConfiguration } from '../interfaces/evaluation-configuration-service';

type Owner = WorkspaceContext & { owner: string };
type Target = Owner & { id: string };
type Operation = Owner & { key: string };
type Lease = Operation & { token: string };
type ConfigRow = { config_json: string; document_content: string | null };
type ClaimedRow = { owner_id: string; operation_key: string; configuration_id: string; request_id: string };
const scoped = 'project_id=$1 AND workspace_id=$2';
const owned = scoped + ' AND owner_id=$3';
const target = owned + ' AND configuration_id=$4';
const operation = owned + ' AND operation_key=$4';
const active = operation + " AND status='running' AND lease_token=$5 AND lease_until>clock_timestamp()";
const scope = (input: WorkspaceContext) => [input.projectId, input.workspaceId];
const owner = (input: Owner) => [...scope(input), input.owner];
const config = (input: Target) => [...owner(input), input.id];
const job = (input: Operation) => [...owner(input), input.key];
const lease = (input: Lease) => [...job(input), input.token];

const readConfiguration = statement<'read', Target, ConfigRow>('read', 'evaluation.reparse.configuration',
  'SELECT config_json,document_content FROM evaluation_configurations WHERE ' + target, config);
const lockConfiguration = statement<'lock', Target, ConfigRow>('lock', 'evaluation.reparse.lock-configuration',
  'SELECT config_json,document_content FROM evaluation_configurations WHERE ' + target, config);
const writeConfiguration = statement<'write', Target & { json: string; previous: string }, never>('write', 'evaluation.reparse.update-configuration',
  'UPDATE evaluation_configurations SET config_json=$5 WHERE ' + target + ' AND config_json=$6',
  input => [...config(input), input.json, input.previous]);
const previousJob = statement<'read', Operation, { configuration_id: string }>('read', 'evaluation.reparse.receipt',
  'SELECT configuration_id FROM evaluation_configuration_parses WHERE ' + operation, job);
const addJob = statement<'write', Operation & { id: string }, never>('write', 'evaluation.reparse.enqueue',
  `INSERT INTO evaluation_configuration_parses
    (project_id,workspace_id,owner_id,operation_key,configuration_id,request_id,status)
    VALUES ($1,$2,$3,$4,$5,$6,'pending') ON CONFLICT DO NOTHING`,
  input => [...job(input), input.id, input.requestId]);
const claimJob = statement<'write', WorkspaceContext & { token: string; leaseMs: number }, ClaimedRow>(
  'write', 'evaluation.reparse.claim',
  `UPDATE evaluation_configuration_parses SET status='running',lease_token=$3,
    lease_until=clock_timestamp()+($4::integer*interval '1 millisecond')
    WHERE (project_id,workspace_id,owner_id,operation_key) = (
      SELECT project_id,workspace_id,owner_id,operation_key FROM evaluation_configuration_parses
      WHERE ${scoped} AND (status='pending' OR (status='running' AND lease_until<=clock_timestamp()))
      ORDER BY created_at,owner_id,operation_key LIMIT 1 FOR UPDATE SKIP LOCKED
    ) RETURNING owner_id,operation_key,configuration_id,request_id`,
  input => [...scope(input), input.token, input.leaseMs]);
const extendLease = statement<'write', Lease & { leaseMs: number }, never>('write', 'evaluation.reparse.renew',
  "UPDATE evaluation_configuration_parses SET lease_until=clock_timestamp()+($6::integer*interval '1 millisecond') WHERE " + active,
  input => [...lease(input), input.leaseMs]);
const completeJob = statement<'write', Lease & { result: 'completed' | 'failed' }, never>('write', 'evaluation.reparse.finish',
  'UPDATE evaluation_configuration_parses SET status=$6,lease_token=NULL,lease_until=NULL WHERE ' + active,
  input => [...lease(input), input.result]);

const keyMismatch = () => requestError('EVALUATION_CONFIG_OPERATION_CONFLICT', 'conflict',
  'This idempotency key belongs to a different evaluation configuration request.');
const alreadyParsing = () => requestError('EVALUATION_CONFIG_ALREADY_PARSING', 'conflict', 'This evaluation configuration is already being parsed.');
class LostParseLease extends Error {}

export function createPostgresConfigurationReparse(runner: TransactionRunner<WorkspaceContext>): ConfigurationReparseRepository {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.configuration-reparse');
  const enqueueOperation = storage.transaction('enqueue', async (db, context, id: string, key: string) => {
    const input = { ...context, owner: context.principalId, id, key };
    const [previous] = await db.query(previousJob, input);
    if (previous) {
      if (previous.configuration_id !== id) throw keyMismatch();
      return;
    }
    const [stored] = await db.lockRows(lockConfiguration, input, 'exclusive');
    if (!stored) throw requestError('EVALUATION_CONFIG_NOT_FOUND', 'not-found', 'Evaluation configuration not found.');
    const { error: _error, ...configuration } = JSON.parse(stored.config_json) as EvaluationConfiguration;
    if (!(await db.execute(addJob, input)).affectedRows) {
      const [concurrent] = await db.query(previousJob, input);
      if (!concurrent) throw alreadyParsing();
      if (concurrent.configuration_id !== id) throw keyMismatch();
      return;
    }
    const json = JSON.stringify({ ...configuration, parseStatus: 'parsing' });
    await db.execute(writeConfiguration, { ...input, json, previous: stored.config_json });
    await notifyWork(db, 'configuration-parse');
  });
  const claimOperation = storage.transaction('claim', async (db, context, leaseMs: number) => {
    const token = randomUUID();
    const [row] = (await db.execute(claimJob, { ...context, token, leaseMs })).rows;
    if (!row) return;
    const [stored] = await db.query(readConfiguration, { ...context, owner: row.owner_id, id: row.configuration_id });
    if (!stored) return;
    return { owner: row.owner_id, key: row.operation_key, token, requestId: row.request_id, json: stored.config_json,
      document: stored.document_content ?? undefined, configuration: JSON.parse(stored.config_json) as EvaluationConfiguration };
  });
  const renewOperation = storage.transaction('renew',
    async (db, context, claim: ParseClaim, leaseMs: number) =>
      Boolean((await db.execute(extendLease, { ...context, ...claim, leaseMs })).affectedRows));
  const finishOperation = storage.transaction('finish',
    async (
      db, context,
      claim: ParseClaim,
      configuration: EvaluationConfiguration,
      result: 'failed' | 'completed',
    ) => {
      const input = { ...context, ...claim };
      const update = await db.execute(writeConfiguration, {
        ...input, id: configuration.id, json: JSON.stringify(configuration), previous: claim.json,
      });
      if (!update.affectedRows || !(await db.execute(completeJob, { ...input, result })).affectedRows) throw new LostParseLease();
      return true;
    });

  return {
    enqueue: enqueueOperation,
    claim: claimOperation,
    renew: renewOperation,
    async finish(context, claim, configuration) {
      const result = configuration.parseStatus === 'failed' ? 'failed' : 'completed';
      try {
        return await finishOperation(context, claim, configuration, result);
      } catch (error) {
        if (error instanceof LostParseLease) return false;
        throw error;
      }
    },
  };
}
