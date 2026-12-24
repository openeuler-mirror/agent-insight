import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { EvaluationConfiguration, EvaluationConfigurationRepository } from '../interfaces/internal/evaluation-configuration';
import { benchmarkQueryKey, includesOutcome, includesRouting } from '../application/skill-benchmark-generation';
import type { BenchmarkConfigurationWriter } from '../interfaces/internal/skill-benchmark-generation';

type Scope = { projectId: string; workspaceId: string; ownerId: string };
type StoredRow = { config_json: string };

const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const columns = 'project_id, workspace_id, owner_id';
const scope = (ctx: WorkspaceContext): Scope => ({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, ownerId: ctx.principalId });
const values = (a: Scope) => [a.projectId, a.workspaceId, a.ownerId];
const list = statement<'read', Scope, StoredRow>('read', 'evaluation.list-configurations',
  'SELECT config_json FROM evaluation_configurations WHERE ' + owned + ' ORDER BY position, configuration_id', values);
const lock = statement<'lock', Scope, { owner_id: string }>('lock', 'evaluation.lock-configuration-owner',
  'SELECT owner_id FROM evaluation_configuration_owners WHERE ' + owned, values);
const createScope = statement<'write', Scope, never>('write', 'evaluation.create-configuration-owner',
  'INSERT INTO evaluation_configuration_owners (' + columns + ') VALUES ($1,$2,$3)', values);
const lastPosition = statement<'read', Scope, { position: string }>('read', 'evaluation.next-configuration-position',
  'SELECT COALESCE(MAX(position),0)::varchar AS position FROM evaluation_configurations WHERE ' + owned, values);
const insert = statement<'write', Scope & { row: EvaluationConfiguration; position: string }, never>('write', 'evaluation.insert-configuration',
  'INSERT INTO evaluation_configurations (' + columns + ', configuration_id, position, config_json) ' +
    'VALUES ($1,$2,$3,$4,$5,$6)',
  a => [...values(a), a.row.id, a.position, JSON.stringify(a.row)]);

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
      await session.execute(insert, { ...owner, row: configuration, position: String(++position) });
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

  async function retryCreateOwner<T>(operation: () => Promise<T>) {
    try { return await operation(); } catch (error) {
      if (!hasStorageUniqueConflict(error)) throw error;
      return operation();
    }
  }

  return {
    appendGeneratedBenchmark: (context, skill, input) =>
      retryCreateOwner(() => appendGeneratedBenchmarkOperation(context, scope(context), skill, input)),
    list: listOperation,
  };
}
