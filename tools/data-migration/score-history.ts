import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import type { TransactionRunner } from '../../packages/core/foundation/storage/interfaces/transactional/session';
import { defineStatement } from '../../packages/core/foundation/storage/runtime/statements';
import { benchmarkFingerprint } from '../../packages/core/evaluation/application/benchmark';
import { parseExperimentDraft } from '../../packages/core/evaluation/validation/experiment-input';
import { createExperimentRecords } from '../../packages/core/evaluation/adapters/experiment-records';
import type { CaseResult } from '../../packages/core/evaluation/interfaces/experiment-service';
import type { EvaluatorRef } from '../../packages/core/evaluation/interfaces/evaluation-service';

type Key = { ctx: WorkspaceContext; id: string };
type Written = { name: string; createdAt: string; jobId: string; key: string; hash: string; plan: string;
  view: string; results: string; total: number };
type Row = { name: string; created_at: Date | string; job_id: string; create_key: string; request_digest: string;
  plan_json: string; view_plan_json: string; results_json: string; state: string; total_cases: number; completed_cases: number };
const keyValues = ({ctx,id}: Key) => [ctx.projectId, ctx.workspaceId, ctx.principalId, id];
const insert = defineStatement<'write', Key & Written, never>('write', 'witty.completed-score-history',
  `INSERT INTO evaluation_experiments (project_id,workspace_id,owner_id,experiment_id,name,created_at,job_id,queued_at,
     create_key,request_digest,plan_json,view_plan_json,results_json,total_cases,completed_cases,state)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$8,$9,$10,$11,$12,$13,$13,'completed') ON CONFLICT DO NOTHING`,
  i => [...keyValues(i),i.name,i.createdAt,i.jobId,i.key,i.hash,i.plan,i.view,i.results,i.total], {utcParams:[6]});
const read = defineStatement<'read', Key, Row>('read','witty.read-score-history',
  `SELECT name,created_at,job_id,create_key,request_digest,plan_json,view_plan_json,results_json,state,total_cases,completed_cases
   FROM evaluation_experiments WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND experiment_id=$4 AND deleted_at IS NULL`, keyValues);

type SourceCase = { id: string; executionId: string; input: string; reference: string; output: string };
type Source = { id: string; jobId: string; name: string; createdAt: string; cases: SourceCase[]; results: CaseResult[]; evaluators: EvaluatorRef[] };
type TraceLink = { traceId: string; spanId: string; revision: string };
function checkRow(row: Row | undefined, id: string, digest: string) {
  if (!row || row.request_digest !== digest || row.create_key !== 'witty-score:' + id || row.state !== 'completed' ||
      row.total_cases !== row.completed_cases || benchmarkFingerprint([id,row.name,new Date(row.created_at).toISOString(),row.job_id,
        JSON.parse(row.plan_json),JSON.parse(row.view_plan_json),JSON.parse(row.results_json),row.total_cases]).slice(7) !== digest)
    throw Error('Historical score experiment read-back conflict');
}

export function scoreHistory(runner: TransactionRunner<WorkspaceContext>, project: string) {
  const records = createExperimentRecords(runner, project);
  return {
    async apply(ctx: WorkspaceContext, source: Source, linked: (executionId: string) => Promise<TraceLink | undefined>) {
      const cases = [], evidence = [];
      const traceIds = new Map<string,string>();
      for (const item of source.cases) {
        const link = await linked(item.executionId);
        if (!link) return;
        evidence.push({caseId:item.id,...link,referenceOutput:item.reference});
        cases.push({id:item.id,input:item.input,reference:item.reference,output:item.output,traceId:link.traceId});
        traceIds.set(item.id,link.traceId);
      }
      const {plan} = parseExperimentDraft({name:source.name,plan:{mode:'score_only',evaluators:source.evaluators,evidence}});
      const frozen = {...plan,cases};
      const results = source.results.map(r => ({...r,traceId:traceIds.get(r.caseId)}));
      const createdAt = new Date(source.createdAt).toISOString();
      const digest = benchmarkFingerprint([source.id,source.name,createdAt,source.jobId,frozen,plan,results,cases.length]).slice(7);
      const key = {ctx,id:source.id};
      await runner.transaction(ctx, async db => {
        await db.execute(insert, {...key,name:source.name,createdAt,jobId:source.jobId,
          key:'witty-score:' + source.id, hash:digest,plan:JSON.stringify(frozen),view:JSON.stringify(plan),
          results:JSON.stringify(results),total:cases.length});
        checkRow((await db.query(read,key))[0],source.id,digest);
      });
      return {experimentId:source.id,scoreHistoryDigest:digest,cases:cases.length,resultCount:results.length};
    },
    async verify(ctx: WorkspaceContext, receipt: {experimentId:string;scoreHistoryDigest:string;cases:number;resultCount:number}) {
      const key = {ctx,id:receipt.experimentId};
      await runner.read(ctx, async db => checkRow((await db.query(read,key))[0],key.id,receipt.scoreHistoryDigest));
      const report = await records.report(ctx,key.id);
      if (!report || report.experiment.state !== 'completed' || report.experiment.plan.mode !== 'score_only' ||
          report.job?.completedCases !== receipt.cases || report.results.length !== receipt.resultCount)
        throw Error('Native experiment report could not reproduce historical scores');
    },
  };
}
