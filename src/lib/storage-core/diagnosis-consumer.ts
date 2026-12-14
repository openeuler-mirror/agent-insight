import {prismaRaw} from '@/lib/storage/prisma';
import {getActiveConfig} from '@/lib/storage/server-config';
import {loadSkillVersionSnapshot} from '@/lib/engine/skill-opt/version-snapshot';
import {contentHash,type DiagnosisSnapshot} from '@/lib/diagnosis/contracts';
import type {AgentDebugCoreReport} from '@/lib/diagnosis/core-run';
import {requireCoreExperimentContext} from './experiments';
import {requestCore} from './server';
import {controllerHeaders} from './controller';
import {freezeModelSelection} from './frozen-model';

export interface CoreDiagnosisRun {
 id:string;status:string;generator?:string;errorMessage:string|null;createdAt:string;completedAt?:string|null;input_hash:string;snapshot:DiagnosisSnapshot;
 source_model_selection?:Record<string,unknown>|null;source_model_selection_consistent?:boolean;source_runplans?:unknown[];
 historical_inert?:boolean;
 report:AgentDebugCoreReport|null;progress:unknown;execution_id:string;experiment_id:string|null;case_id:string|null;
}
function visibleDiagnosis(value:CoreDiagnosisRun){const visible={...value,status:value.status==='queued'?'pending':value.status};delete visible.historical_inert;return visible;}
export async function diagnosisCoreRequest<T=CoreDiagnosisRun>(action:string,payload:Record<string,unknown>={},context=requireCoreExperimentContext(),attest=false):Promise<T>{
 const body=JSON.stringify({...payload,action,operation_key:payload.operation_key||context.operationKey+':diagnosis:'+action});
 if(Buffer.byteLength(body,'utf8')>24*1024*1024)throw Object.assign(new Error('Diagnosis evidence exceeds byte budget'),{status:413});
 const headers=attest||['preview','submit','freeze_report'].includes(action)?await controllerHeaders(context.actor,body,'experiment-frozen-assets/v1'):{};
 for(let attempt=0;attempt<3;attempt++){
  try{const {data}=await requestCore('/v1/compat/diagnosis-runs?'+new URLSearchParams({workspace_id:context.actor.workspace}),{token:context.actor.token,method:'POST',body,headers,responseLimit:64*1024*1024,timeoutMs:120_000},context.options.fetcher||fetch);if(!Object.hasOwn(data,'value'))throw Object.assign(new Error('Invalid Diagnosis response'),{status:502});return data.value as T;}
  catch(error){const status=error&&typeof error==='object'&&'status'in error?error.status:undefined;if(attempt===2||(status!==undefined&&status!==502&&status!==503))throw error;await new Promise(resolve=>setTimeout(resolve,50*(attempt+1)));}
 }
 throw Object.assign(new Error('Diagnosis storage unavailable'),{status:503});
}
export async function freezeCoreDiagnosisAssets(){
 const context=requireCoreExperimentContext();
 const rows=await prismaRaw.skill.findMany({where:{OR:[{user:context.actor.username},{user:null}]},include:{versions:{orderBy:{version:'asc'}}},orderBy:{id:'asc'},take:1001});
 if(rows.length>1000)throw Object.assign(new Error('Diagnosis Skill catalog exceeds budget'),{status:413});
 const flows=rows.length?await prismaRaw.parsedFlow.findMany({where:{skillId:{in:rows.map(row=>row.id)},OR:[{user:context.actor.username},{user:null}]}}):[];
 const frozenSkills=rows.sort((a,b)=>Number(b.user===context.actor.username)-Number(a.user===context.actor.username)||a.id.localeCompare(b.id)).map(row=>({id:row.id,name:row.name,user:row.user,activeVersion:row.activeVersion,versions:row.versions.map(version=>{
  const files=loadSkillVersionSnapshot({skillId:row.id,version:version.version,row:version});
  let declared:unknown;try{declared=JSON.parse(version.files||'[]');}catch{declared=null;}
  const complete=Array.isArray(declared)&&declared.every(file=>typeof file==='string'&&(file.toLowerCase()==='skill.md'||Object.hasOwn(files,file)));
  return {version:version.version,content:version.content,semanticVersion:version.semanticVersion,files:complete?files:null,contentHash:complete?contentHash(files):null};
 }),parsedFlows:flows.filter(flow=>flow.skillId===row.id)}));
 return {frozen_skills:frozenSkills,model_selection:freezeModelSelection(await getActiveConfig(context.actor.username))};
}
export async function readCoreDiagnosis(id:string){return visibleDiagnosis(await diagnosisCoreRequest('read',{diagnosis_id:id}));}
export function verifyCoreDiagnosisSource(id:string){return diagnosisCoreRequest<{valid:true;historical_origin?:boolean}>('verify_source',{diagnosis_id:id});}
export async function listCoreDiagnoses(experimentId:string,caseId:string){
 const rows=await diagnosisCoreRequest<Array<{id:string;status:string;createdAt:string;generator?:string}>>('list',{experiment_id:experimentId,case_id:caseId,limit:10});
 return rows.map(({id,status,createdAt,generator})=>({id,status:status==='queued'?'pending':status,createdAt,generator}));
}
