import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { ExperimentWatchClaim, ExperimentWatchRecords } from '../interfaces/internal/experiment-watch';
import { experimentError, maxExperimentCases } from '../validation/experiment-input';
import { experimentView } from '../application/experiment-records';
import type { CaseResult, FrozenExperimentPlan } from '../interfaces/experiment-service';

type Scope = { projectId: string; workspaceId: string };
type OwnedExperiment = Scope & { ownerId: string; id: string };
type Lease = OwnedExperiment & { token: string };
type ClaimedRow = { owner_id: string; experiment_id: string; enabled_at: Date; scan_cursor: string | null; plan_json: string };
type ResultsRow = { name: string; created_at: Date; plan_json: string; results_json: string };
const key = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND experiment_id=$4';
const leased = key + ' AND lease_token=$5 AND lease_until>clock_timestamp() AND stopped_at IS NULL';
const join = 'e.project_id=w.project_id AND e.workspace_id=w.workspace_id AND e.owner_id=w.owner_id AND e.experiment_id=w.experiment_id';
export const experimentWatchEnabled = `e.state IN ('queued','running','completed') AND
  EXISTS (SELECT 1 FROM evaluation_experiment_watches w WHERE ${join} AND w.stopped_at IS NULL)`;
const active = "e.state='completed' AND e.deleted_at IS NULL";
const idValues = (input: OwnedExperiment) => [input.projectId, input.workspaceId, input.ownerId, input.id];
const leaseValues = (input: Lease) => [...idValues(input), input.token];
const owner = (context: WorkspaceContext, id: string) => ({
  projectId: context.projectId, workspaceId: context.workspaceId, ownerId: context.principalId, id,
});

const activate = statement<'write', OwnedExperiment, never>('write', 'evaluation.experiment-watch-activate', `INSERT INTO evaluation_experiment_watches
  (project_id, workspace_id, owner_id, experiment_id, enabled_at, next_scan_at)
  SELECT project_id, workspace_id, owner_id, experiment_id, queued_at, queued_at FROM evaluation_experiments
    WHERE ${key} AND (plan_json::json->'watch') IS NOT NULL`, idValues);
const exists = statement<'read', OwnedExperiment, { enabled: boolean }>('read', 'evaluation.experiment-watch-enabled', `
  SELECT ${experimentWatchEnabled} AS enabled
  FROM evaluation_experiments e WHERE ${key} AND e.deleted_at IS NULL`, idValues);
const stop = statement<'write', OwnedExperiment, never>('write', 'evaluation.experiment-watch-stop', `UPDATE evaluation_experiment_watches
  SET stopped_at=clock_timestamp(), lease_token=NULL, lease_until=NULL WHERE ${key} AND stopped_at IS NULL`, idValues);
const stopInitialScoring = statement<'write', OwnedExperiment, never>('write', 'evaluation.experiment-watch-stop-initial-scoring', `
  UPDATE evaluation_experiments SET state='cancelled',lease_token=NULL,lease_until=NULL
  WHERE ${key} AND state IN ('queued','running') AND deleted_at IS NULL`, idValues);
const claim = statement<'write', Scope & { token: string; leaseMs: number }, ClaimedRow>('write', 'evaluation.experiment-watch-claim', `
  WITH next AS (
    SELECT w.owner_id,w.experiment_id FROM evaluation_experiment_watches w JOIN evaluation_experiments e ON ${join}
    WHERE w.project_id=$1 AND w.workspace_id=$2 AND w.stopped_at IS NULL AND w.next_scan_at<=clock_timestamp()
      AND (w.lease_until IS NULL OR w.lease_until<=clock_timestamp()) AND ${active}
    ORDER BY w.next_scan_at,w.experiment_id LIMIT 1 FOR UPDATE OF w SKIP LOCKED
  )
  UPDATE evaluation_experiment_watches w
    SET lease_token=$3,lease_until=clock_timestamp()+($4::integer*interval '1 millisecond')
  FROM next,evaluation_experiments e
  WHERE w.project_id=$1 AND w.workspace_id=$2 AND w.owner_id=next.owner_id AND w.experiment_id=next.experiment_id AND ${join}
  RETURNING w.owner_id,w.experiment_id,w.enabled_at,w.scan_cursor,e.plan_json`,
  input => [input.projectId, input.workspaceId, input.token, input.leaseMs]);
const renew = statement<'write', Lease & { leaseMs: number }, never>('write', 'evaluation.experiment-watch-renew', `
  UPDATE evaluation_experiment_watches SET lease_until=clock_timestamp()+($6::integer*interval '1 millisecond')
  WHERE ${leased}`, input => [...leaseValues(input), input.leaseMs]);
const current = statement<'lock', Lease, { lease_token: string }>('lock', 'evaluation.experiment-watch-lease', `
  SELECT lease_token FROM evaluation_experiment_watches WHERE ${leased}`, leaseValues);
const currentExperiment = statement<'lock', OwnedExperiment, ResultsRow>('lock', 'evaluation.experiment-watch-experiment', `
  SELECT name,created_at,plan_json,results_json FROM evaluation_experiments e WHERE ${key} AND ${active}`, idValues);
const add = statement<'write', Lease & {
  plan: string; view: string; results: string;
}, never>('write', 'evaluation.experiment-watch-add-result', `UPDATE evaluation_experiments e
  SET plan_json=$6,view_plan_json=$7,results_json=$8,total_cases=total_cases+1,completed_cases=completed_cases+1,plan_revision=plan_revision+1
  WHERE ${key} AND ${active} AND EXISTS (
    SELECT 1 FROM evaluation_experiment_watches WHERE ${leased}
  )`, input => [...leaseValues(input), input.plan, input.view, input.results]);
const advance = statement<'write', Lease & { cursor: string }, never>('write', 'evaluation.experiment-watch-schedule', `
  UPDATE evaluation_experiment_watches SET scan_cursor=$6,lease_token=NULL,lease_until=NULL,
    next_scan_at=clock_timestamp()+($7::integer*interval '1 millisecond') WHERE ${leased}`,
  input => [...leaseValues(input), input.cursor || null, input.cursor ? 0 : 2000]);

export async function activateExperimentWatch(session: WriteSession, input: OwnedExperiment) {
  await session.execute(activate, input);
}

export function createExperimentWatchRecords(runner: TransactionRunner<WorkspaceContext>): ExperimentWatchRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-watch');
  const lease = (context: WorkspaceContext, watch: ExperimentWatchClaim): Lease => ({
    ...owner(context, watch.id), ownerId: watch.ownerId, token: watch.token,
  });
  const isEnabled = storage.snapshot('enabled', async (session, context, id: string) =>
    Boolean((await session.query(exists, owner(context, id)))[0]?.enabled));
  return {
    claim: storage.transaction('claim', async (session, context, leaseMs: number) => {
      const token = randomUUID();
      const [row] = (await session.execute(claim, { ...context, token, leaseMs })).rows;
      if (!row) return undefined;
      return { id: row.experiment_id, ownerId: row.owner_id, token, enabledAt: new Date(row.enabled_at).toISOString(),
        cursor: row.scan_cursor ?? '', plan: JSON.parse(row.plan_json) as FrozenExperimentPlan };
    }),
    renew: storage.transaction('renew', async (session, context, watch: ExperimentWatchClaim, leaseMs: number) => {
      return (await session.execute(renew, { ...lease(context, watch), leaseMs })).affectedRows === 1;
    }),
    isEnabled,
    stop: storage.transaction('stop', async (session, context, id: string) => {
      const selected = owner(context, id);
      if (!(await session.query(exists, selected)).length) {
        throw experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');
      }
      if ((await session.execute(stop, selected)).affectedRows) await session.execute(stopInitialScoring, selected);
      return { watchMode: false as const };
    }),
    add: storage.transaction('save-case', async (session, context, leaseClaim: ExperimentWatchClaim, addition) => {
      const selector = lease(context, leaseClaim);
      if (!(await session.lockRows(current, selector, 'exclusive')).length) return false;
      const [row] = await session.lockRows(currentExperiment, selector, 'exclusive');
      if (!row) return false;
      const plan = JSON.parse(row.plan_json) as FrozenExperimentPlan;
      if (plan.mode !== 'score_only' || !plan.watch) return false;
      if (plan.evidence.some(item => item.traceId === addition.selection.traceId)) return true;
      if (plan.cases.length >= maxExperimentCases) {
        await session.execute(stop, selector);
        return false;
      }
      const expanded = { ...plan, evidence: [...plan.evidence, addition.selection], cases: [...plan.cases, addition.item] };
      const view = experimentView({ id: selector.id, name: row.name, state: 'completed',
        createdAt: new Date(row.created_at).toISOString(), plan: expanded });
      const results = [...JSON.parse(row.results_json) as CaseResult[], ...addition.results];
      const written = await session.execute(add, {
        ...selector, plan: JSON.stringify(expanded), view: JSON.stringify(view.plan), results: JSON.stringify(results),
      });
      if (written.affectedRows && expanded.cases.length >= maxExperimentCases) await session.execute(stop, selector);
      return written.affectedRows === 1;
    }),
    advance: storage.transaction('schedule', async (session, context, watch: ExperimentWatchClaim, cursor: string) => {
      await session.execute(advance, { ...lease(context, watch), cursor });
    }),
  };

}
