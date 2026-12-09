import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { EvaluationConfigurationRepository, SavedConfiguration } from '../interfaces/internal/evaluation-configuration';
import { benchmarkQueryKey, includesOutcome, includesRouting } from '../application/skill-benchmark-generation';
import type { BenchmarkConfigurationWriter } from '../interfaces/internal/skill-benchmark-generation';
import { requestError } from '../validation/evaluation-request-input';
import type { EvaluationConfiguration } from '../interfaces/evaluation-configuration-service';
import { createPostgresRoutingBackfill } from './evaluation-routing-backfill-postgresql';
import { createPostgresConfigurationReparse } from './evaluation-configuration-reparse-postgresql';

type Scope = { projectId: string; workspaceId: string; ownerId: string };
type WriteKey = Scope & { operation: 'create' | 'replace'; key: string };
type StoredRow = { config_json: string };

const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const columns = 'project_id, workspace_id, owner_id';
const scope = (ctx: WorkspaceContext): Scope => ({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, ownerId: ctx.principalId });
const values = (a: Scope) => [a.projectId, a.workspaceId, a.ownerId];
const opValues = (a: WriteKey) => [...values(a), a.operation, a.key];
const list = statement<'read', Scope, StoredRow>('read', 'evaluation.list-configurations',
  'SELECT config_json FROM evaluation_configurations WHERE ' + owned + ' ORDER BY position, configuration_id', values);
const read = statement<'read', Scope & { id: string }, StoredRow>('read', 'evaluation.read-configuration',
  'SELECT config_json FROM evaluation_configurations WHERE ' + owned + ' AND configuration_id=$4', a => [...values(a), a.id]);
const lock = statement<'lock', Scope, { owner_id: string }>('lock', 'evaluation.lock-configuration-owner',
  'SELECT owner_id FROM evaluation_configuration_owners WHERE ' + owned, values);
const createScope = statement<'write', Scope, never>('write', 'evaluation.create-configuration-owner',
  'INSERT INTO evaluation_configuration_owners (' + columns + ') VALUES ($1,$2,$3)', values);
const previous = statement<'read', WriteKey, { request_digest: string; result_json: string }>('read', 'evaluation.read-configuration-operation',
  'SELECT request_digest, result_json FROM evaluation_configuration_operations WHERE ' + owned + ' AND operation=$4 AND operation_key=$5', opValues);
const receipt = statement<'write', WriteKey & { digest: string; result: string }, never>('write', 'evaluation.insert-configuration-operation',
  'INSERT INTO evaluation_configuration_operations (' + columns +
    ', operation, operation_key, request_digest, result_json) VALUES ($1,$2,$3,$4,$5,$6,$7)',
  a => [...opValues(a), a.digest, a.result]);
const clear = statement<'write', Scope, never>('write', 'evaluation.clear-configurations',
  'DELETE FROM evaluation_configurations WHERE ' + owned, values);
const lastPosition = statement<'read', Scope, { position: string }>('read', 'evaluation.next-configuration-position',
  'SELECT COALESCE(MAX(position),0)::varchar AS position FROM evaluation_configurations WHERE ' + owned, values);
const insert = statement<'write', Scope & { row: SavedConfiguration; position: string }, never>('write', 'evaluation.insert-configuration',
  'INSERT INTO evaluation_configurations (' + columns + ', configuration_id, position, config_json, document_content) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7)',
  a => [...values(a), a.row.configuration.id, a.position, JSON.stringify(a.row.configuration), a.row.document ?? null]);

export function createEvaluationConfigurationPostgresql(runner: TransactionRunner<WorkspaceContext>): EvaluationConfigurationRepository & BenchmarkConfigurationWriter {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.configuration');
  const appendGeneratedBenchmarkOperation = storage.transaction('append-generated-benchmark', async (session, _context, owner: Scope, skill: Parameters<BenchmarkConfigurationWriter['appendGeneratedBenchmark']>[1],
      input: Parameters<BenchmarkConfigurationWriter['appendGeneratedBenchmark']>[2]) => {
    if (!(await session.lockRows(lock, owner, 'exclusive')).length) await session.execute(createScope, owner);
    const [last] = await session.query(lastPosition, owner);
    const rows = (await session.query(list, owner)).map(row => JSON.parse(row.config_json) as EvaluationConfiguration)
      .filter(row => row.skill === skill.name && row.skillVersion === skill.version ||
        includesRouting(row) && row.expectedSkills?.some(ref => ref.skill === skill.name && ref.version === skill.version));
    const routeKeys = new Set(rows.filter(includesRouting).map(row => benchmarkQueryKey(row.query ?? '')));
    const created: Awaited<ReturnType<BenchmarkConfigurationWriter['appendGeneratedBenchmark']>>['created'] = { routing: [], outcome: [] };
    const skipped = { routingDuplicates: [] as string[], outcomeAlreadyExists: Boolean(input.outcome && rows.some(includesOutcome)) };
    let position = BigInt(last.position);
    async function add(configuration: EvaluationConfiguration) {
      await session.execute(insert, { ...owner, row: { configuration }, position: String(++position) });
    }
    for (const route of input.routing) {
      const key = benchmarkQueryKey(route.query);
      if (routeKeys.has(key)) { skipped.routingDuplicates.push(route.query); continue; }
      const id = randomUUID();
      await add({ ...route, id, datasetType: 'routing', skill: skill.name, skillVersion: skill.version,
        expectedSkills: [{ skill: skill.name, version: skill.version }], standardAnswer: '', parseStatus: 'completed', editable: true });
      routeKeys.add(key);
      created.routing.push({ id, query: route.query });
    }
    const outcomeCount = rows.filter(includesOutcome).length;
    if (input.outcome && !skipped.outcomeAlreadyExists) {
      const id = randomUUID();
      await add({ ...input.outcome, id, datasetType: 'outcome', skill: skill.name, skillVersion: skill.version,
        parseStatus: 'completed', editable: true,
        extractedKeyActions: input.outcome.keyActions.map((point, index) => ({ ...point, id: id + '-' + index, controlFlowType: 'linear' })) });
      created.outcome.push({ id, query: input.outcome.query });
    }
    return { created, skipped, inventory: { routingCount: rows.filter(includesRouting).length + created.routing.length,
      outcomeCount: outcomeCount + created.outcome.length } };
  });
  const listOperation = storage.snapshot('list', async (session, context) => (await session.query(list, scope(context)))
    .map(row => JSON.parse(row.config_json) as EvaluationConfiguration));
  const readOperation = storage.snapshot('read', async (session, context, id: string) => {
    const [row] = await session.query(read, { ...scope(context), id });
    return row && JSON.parse(row.config_json) as EvaluationConfiguration;
  });

  async function mutate<T>(session: WriteSession, owner: Scope, operation: WriteKey['operation'], key: string, digest: string,
    work: () => Promise<T>): Promise<T> {
    const op = { ...owner, operation, key };
    if (!(await session.lockRows(lock, owner, 'exclusive')).length) await session.execute(createScope, owner);
    const [saved] = await session.query(previous, op);
    if (saved) {
      if (saved.request_digest !== digest) throw requestError('EVALUATION_CONFIG_OPERATION_CONFLICT', 'conflict',
        'This idempotency key belongs to a different evaluation configuration request.');
      return JSON.parse(saved.result_json) as T;
    }
    const result = await work();
    await session.execute(receipt, { ...op, digest, result: JSON.stringify(result ?? null) });
    return result;
  }

  const createOperation = storage.transaction('create',
    (session, context, key: string, digest: string, make: () => SavedConfiguration) => {
      const owner = scope(context);
      return mutate(session, owner, 'create', key, digest, async () => {
        const row = make();
        const [last] = await session.query(lastPosition, owner);
        const position = String(BigInt(last.position) + 1n);
        await session.execute(insert, { ...owner, row, position });
        return row.configuration;
      });
    });
  const replaceOperation = storage.transaction('replace',
    (session, context, key: string, digest: string, make: () => readonly SavedConfiguration[]) => {
      const owner = scope(context);
      return mutate(session, owner, 'replace', key, digest, async () => {
        const rows = make();
        await session.execute(clear, owner);
        await session.executeMany(insert, rows.map((row, i) => ({ ...owner, row, position: String(i + 1) })));
      });
    });

  async function retryCreateOwner<T>(operation: () => Promise<T>) {
    try { return await operation(); } catch (error) {
      if (!hasStorageUniqueConflict(error)) throw error;
      return operation();
    }
  }

  return {
    appendGeneratedBenchmark: (context, skill, input) =>
      retryCreateOwner(() => appendGeneratedBenchmarkOperation(context, scope(context), skill, input)),
    routingBackfill: createPostgresRoutingBackfill(runner),
    reparse: createPostgresConfigurationReparse(runner),
    list: listOperation,
    read: readOperation,
    create: (context, key, digest, make) => retryCreateOwner(() => createOperation(context, key, digest, make)),
    replace: (context, key, digest, make) => retryCreateOwner(() => replaceOperation(context, key, digest, make)),
  };
}
