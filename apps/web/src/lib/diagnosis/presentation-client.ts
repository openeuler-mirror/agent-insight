import { readCaseDiagnosisContext } from '../../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import { structuredDiagnosisRunView } from './plugin-view';
import { createDiagnosisClient } from '../api/diagnosis';
import { createFaultHistoryClient } from '../api/fault-history';
import { requestResponse } from '../api/json-request';
import { errorMessage, ApiRequestError } from '../errors/api-request';
import type { DiagnosisRun } from '../api/diagnosis';
import { signalNames, type RunActivity, type Artifacts, type RunSummary } from './presentation';
import type { TraceBundleV1 } from './portable-trace';
import { buildTracePortrait } from './trace-portrait';
const api=createDiagnosisClient();const observations=createFaultHistoryClient();
const reply=(data: unknown)=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
function activityView(event: RunActivity): RunActivity {
  return !event.kind && /^(read|write|python|delegate|edit) · /.test(event.message) ? {...event,phase:Math.min(2,event.phase+1)} : event;
}
function view(run: DiagnosisRun) {
 run=structuredDiagnosisRunView(run);
 const m=run.diagnosisDetails??{executionId:run.protocol?.input.executionId??run.evidence?.[0]?.traceId??'',anchors:[],status:({queued:'queued',running:'running',completed:'done',failed:'failed',cancelled:'stopped',stopping:'stopping'} as const)[run.state],artifacts:{},startedAt:undefined,finishedAt:undefined,activities:undefined,candidateProgress:undefined};
 const activities=m.activities?.map(activityView);
 const caseSnapshot=readCaseDiagnosisContext(run);
 return {runId:run.id,executionId:m.executionId,createdAt:run.createdAt,status:m.status,anchors:m.anchors,
  evaluation:caseSnapshot?{experimentId:caseSnapshot.experimentId,caseId:caseSnapshot.caseId}:undefined,
  ready:Object.keys(m.artifacts),error:run.failure?errorMessage(new ApiRequestError(500,run.failure)):undefined,
  startedAt:m.startedAt,finishedAt:m.finishedAt,phaseStartedAt:activities?.find(event=>event.phase===activities?.at(-1)?.phase)?.at,
  activity:activities?.at(-1),candidateProgress:m.candidateProgress};
}
export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
 const url=new URL(input,'http://platform.local');
 const match=/^\/v1\/projects\/([^/]+)\/(diagnosis\/runs|observation\/observation-data)$/.exec(url.pathname);
 if(!match)return requestResponse(fetch,input,init?.signal??undefined,init);
 const projectId=decodeURIComponent(match[1]);const q=url.searchParams;const signal=init?.signal??undefined;
 try {
  if(match[2].startsWith('observation')){
   const filtered=new URLSearchParams();
   for(const key of ['agentName','query','skill','ownership'])if(q.get(key))filtered.set(key,q.get(key)!);
   if(q.get('anomaly'))filtered.set('anomaly',q.get('anomaly')==='unknown'?'normal':q.get('anomaly')!);
   if(q.get('onlySubagents')==='1')filtered.set('scope','subagent');else filtered.set('scope','main');
   const hours=({'24h':24,'7d':168,'30d':720} as Record<string,number>)[q.get('time')??''];
   if(hours)filtered.set('timeFrom',new Date(Date.now()-hours*3600000).toISOString());
   if(q.get('facet')){
    const skills=q.get('facet')==='skills';filtered.set('facet','values');filtered.set('column',skills?'skill':q.get('column')??'agentName');
    const data=await (await requestResponse(fetch,url.pathname+'?'+filtered,signal)).json();
    return reply((data.values??[]).map((raw:{value:string}|string)=>{const value=typeof raw==='string'?raw:raw.value;return skills?{name:value}:{value};}));
   }
   filtered.set('fields','light');
   const page=Number(q.get('page')??1),size=Number(q.get('pageSize')??10);
   let rows: Record<string,unknown>[],total:number;
   if(q.get('diagnosis')==='unreviewed'){
    const history=await api.list(projectId,undefined,signal);const diagnosed=new Set(history.map(structuredDiagnosisRunView).map(view).filter(run=>['done','queued','running','stopping'].includes(run.status)).map(run=>run.executionId));
    rows=[];let cursor:string|undefined;
    do{const query=new URLSearchParams(filtered);query.set('limit','200');if(cursor)query.set('cursor',cursor);
     const data=await (await requestResponse(fetch,url.pathname+'?'+query,signal)).json();
     rows.push(...data.items.filter((row:{executionId:string})=>!diagnosed.has(row.executionId)));
     if(data.nextCursor&&data.nextCursor===cursor)throw new Error('Observation cursor did not advance.');cursor=data.nextCursor;
    }while(cursor);
    total=rows.length;rows=rows.slice((page-1)*size,page*size);
   }else{
    const query=new URLSearchParams(filtered);query.set('limit',String(size));query.set('page',String(page));
    const stats=new URLSearchParams(filtered);stats.set('summary','statistics');
    const [data,summary]=await Promise.all([query,stats].map(async params=>(await requestResponse(fetch,url.pathname+'?'+params,signal)).json()));
    rows=data.items;total=summary.total;
   }
   const records=rows.map(row=>({...row,upload_id:row.executionId,query:row.input}));
   return reply({records,total,hasMore:page*size<total});
  }
  if(init?.method==='POST'){
   if(q.get('action')==='stop')return reply(view(await api.stop(projectId,q.get('runId')!,signal)));
   const body=JSON.parse(String(init.body));const started=await api.start(projectId,body.executionId,body.anchors??[],body.runId,signal);
   return reply(view(await (await requestResponse(fetch,`/v1/projects/${encodeURIComponent(projectId)}/diagnosis/runs/${encodeURIComponent(started.id)}`,signal)).json()));
  }
  if(q.has('taskId')){const execution=await observations.detail(projectId,{taskId:q.get('taskId')!},signal);return reply(execution);}
  const runId=q.get('runId');
  if(runId){
   if(q.has('artifact'))return reply(await api.artifact(projectId,runId,q.get('artifact')!,signal));
   if(q.has('activity')){const run=await(await requestResponse(fetch,`/v1/projects/${encodeURIComponent(projectId)}/diagnosis/runs/${encodeURIComponent(runId)}`,signal)).json();return reply(run.protocol?structuredDiagnosisRunView(run).diagnosisDetails?.activities??[]:(await api.artifact<RunActivity[]>(projectId,runId,'activity',signal)).map(activityView));}
   if(q.has('tree')||q.has('portrait')){
    const bundle=await api.artifact<TraceBundleV1>(projectId,runId,'source',signal);
    if(q.has('tree'))return reply({executionId:bundle.rootExecutionId,source:{timestamp:bundle.executions[0]?.execution.timestamp},
      sourceExecutionIds:bundle.executions.map(n=>n.execution.id),interactions:bundle.executions.flatMap(n=>(n.session?.interactions??[]).map(raw=>({...raw as object,...(n.execution.id!==bundle.rootExecutionId&&{subagent_session_id:n.execution.taskId})})))});
    const trajectory=await api.artifact<NonNullable<Artifacts['trajectory']>>(projectId,runId,'trajectory',signal);
    const nodes=await api.artifact<{steps: Parameters<typeof buildTracePortrait>[2]}>(projectId,runId,'nodes',signal).catch(()=>null);
    return reply({...buildTracePortrait(bundle,trajectory.events,nodes?.steps??null),signalNames});
   }
   return reply(view(await (await requestResponse(fetch,`/v1/projects/${encodeURIComponent(projectId)}/diagnosis/runs/${encodeURIComponent(runId)}`,signal)).json()));
  }
  const runs=await api.list(projectId,q.get('executionId')??undefined,signal);
  if(!q.has('list'))return reply(runs.map(view));
  return reply(runs.map(run=>{const m=structuredDiagnosisRunView(run).diagnosisDetails;const fallback=view(run);return {runId:run.id,executionId:m?.executionId??fallback.executionId,createdAt:run.createdAt??'',status:m?.status??fallback.status,title:m?.summary?.title??run.protocol?.result?.summary??fallback.executionId,targeted:!!m?.anchors.length,
   findingCount:m?.summary?.findingCount??(run.state==='completed'?run.findings?.length??0:null),modes:m?.summary?.modes??[],modeNames:m?.summary?.modeNames,trace:m?.summary?.trace} satisfies RunSummary;}));
 }catch(error){if(error instanceof ApiRequestError)throw Object.assign(new Error(errorMessage(error)),{code:error.details.code});throw error;}
}
