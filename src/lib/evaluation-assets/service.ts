/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0
 */

import { withEvaluatorCatalogFields, type DatasetField, type DatasetCase } from '@/lib/agent-dataset-model';
import { canonicalAssetJson, assetContentHash } from './canonical';
import type { AssetDraft, AssetVersion, AssetVersionSummary, AssetPublication, AssetKind } from './types';
import { EvaluationAssetError } from './types';
import { agentAssetBusinessId } from './identity';
import { normalizeCases, validateCasesForKind, datasetVersionContent, type AgentDatasetRecord } from '@/server/agent_datasets_storage';
import { evaluatorVersionContent } from '@/server/user_evaluators_storage';
import { presetEvaluators } from '@/lib/evaluators/preset-evaluators';
import { normalizeEvaluatorSkillCards } from '@/lib/evaluators/evaluator-skill-service';
import { findUnsupportedCustomEvaluatorVariables, isValidCustomEvaluatorName, type EvaluatorCard } from '@/lib/evaluators/custom-evaluator-model';
import { listFaultModeIds } from '@/lib/reliability/fault-modes';
import { normalizeTraceCases } from '@/lib/trace-datasets/contracts';
import { requireCoreControlContext } from '@/lib/storage-core/control-context';
import { runWithCoreDatasetActor, findCoreDataset, requireCoreDatasetContext } from '@/lib/storage-core/datasets';
import { runWithCoreEvaluatorActor, readCoreEvaluators, requireCoreEvaluatorContext } from '@/lib/storage-core/evaluators';
import { controllerHeaders } from '@/lib/storage-core/controller';
import { requestCore } from '@/lib/storage-core/server';

export { datasetVersionContent };
export function assertVersionBackend(): void { requireCoreControlContext(); }

type AssetView = {
  head: AssetPublication['head'];
  versions: AssetVersionSummary[];
  selectedVersion: AssetVersion | null;
  draft: AssetDraft | null;
  readOnly: boolean;
};

async function versionRpc<T>(action: string, user: string, kind: AssetKind, businessId: string, fields: Record<string,unknown> = {}): Promise<T> {
  const {actor,options} = requireCoreControlContext();
  if (actor.username !== user) throw new EvaluationAssetError('无权访问此账号的资产',403);
  const body = JSON.stringify({...fields, action, user, kind, businessId});
  const headers = await controllerHeaders(actor,body,'evaluation-versions/v1');
  try {
    const response = await requestCore('/v1/compat/evaluation-versions?'+new URLSearchParams({workspace_id:actor.workspace}),
      {token:actor.token,method:'POST',body,headers,responseLimit:64*1024*1024,timeoutMs:65000},options.fetcher || fetch);
    if (!Object.hasOwn(response.data,'value')) throw new EvaluationAssetError('资产版本响应无效',502);
    return response.data.value as T;
  } catch (error) {
    const status=(error as {status?:number}).status || 502;
    throw new EvaluationAssetError(status===409?'版本已变化，请刷新后重试':status===404?'资产版本不存在或无权访问':'无法读取或更新资产版本',status,status===409?'ASSET_CONFLICT':'ASSET_STORAGE_ERROR');
  }
}

export async function resolveSealedAsset(user:string,kind:AssetKind,ref:{businessId:string;versionId:string;contentHash:string}) {
  const value=await versionRpc<{release_id:string;asset_id:string;content_hash:string;versionHash:string;card?:Record<string,unknown>}>('resolve',user,kind,ref.businessId,{versionId:ref.versionId});
  if(value.versionHash!==ref.contentHash)throw new EvaluationAssetError('冻结的资产摘要不一致',409);
  return value;
}

function versionSpec(kind:AssetKind, content:Record<string,unknown>, source:string, note='') {
  return {contentJson:canonicalAssetJson(content),contentHash:assetContentHash(kind,content),source,note};
}

function agentDefinition(businessId:string):Record<string,unknown> {
  let pair:unknown;try{pair=JSON.parse(businessId);}catch{throw new EvaluationAssetError('Agent 身份无效');}
  if(!Array.isArray(pair)||pair.length!==2||pair.some(v=>typeof v!=='string')||agentAssetBusinessId(pair[0],pair[1])!==businessId)throw new EvaluationAssetError('Agent 平台或名称无效');
  return {platform:pair[0],agentName:pair[1]};
}

async function validateDraftCases(content:Record<string,unknown>,source:Pick<AgentDatasetRecord,'datasetKind'|'generationSource'>) {
  const cases=source.generationSource==='trace'?normalizeTraceCases(content.cases):normalizeCases(content.cases);
  const basic=validateCasesForKind(cases,source.datasetKind);
  if(basic.length)throw new EvaluationAssetError(basic[0].message,422);
  if(source.datasetKind==='reliability'){
    const errors=validateCasesForKind(cases,source.datasetKind,{allowedFaultModeIds:await listFaultModeIds()});
    if(errors.length)throw new EvaluationAssetError(errors[0].message,422);
  }
  return cases;
}

function validateEvaluatorPublication(card:EvaluatorCard,other:EvaluatorCard[]) {
  if(!['LLM','Code','Custom RPC'].includes(card.evaluatorType))throw new EvaluationAssetError('评估器类型无效');
  if(card.evaluatorType!=='LLM')return;
  if(!isValidCustomEvaluatorName(card.name))throw new EvaluationAssetError('评估器名称无效');
  if(other.some(item=>item.evaluatorType==='LLM'&&item.name===card.name))throw new EvaluationAssetError('评估器名称重复');
  if(!card.llmConfig?.systemPrompt?.trim())throw new EvaluationAssetError('systemPrompt 必填');
  const variables=[...findUnsupportedCustomEvaluatorVariables(card.llmConfig.systemPrompt),...findUnsupportedCustomEvaluatorVariables(card.llmConfig.userPrompt || '')];
  if(variables.length)throw new EvaluationAssetError('评估器包含不支持的变量：'+variables.join(', '));
}

function normalizedDraftCase(value:unknown,caseId:string):Record<string,unknown>|null {
  if(value===null)return null;
  if(!value||typeof value!=='object'||Array.isArray(value))throw new EvaluationAssetError('Case 内容无效');
  const input=value as Record<string,unknown>;
  if(input.id!==caseId)throw new EvaluationAssetError('Case 标识不匹配');
  const normalized=normalizeCases([{...input,input:String(input.input || ''),expectedOutput:String(input.expectedOutput || '')}])[0];
  if(!normalized)throw new EvaluationAssetError('Case 内容为空');
  return {...normalized};
}

function publishedDatasetContent(record:AgentDatasetRecord) {
  return datasetVersionContent({...record,fieldsJson:JSON.stringify(record.fields),casesJson:JSON.stringify(record.cases),tagsJson:JSON.stringify(record.tags)});
}

async function datasetSource(id:string) {
  const {actor,options}=requireCoreControlContext();
  const request=new Request('http://localhost/internal/asset-dataset',{headers:{authorization:'Bearer '+actor.token}});
  return runWithCoreDatasetActor(actor,request,async()=>{
    const record=await findCoreDataset(id);
    if(!record)return null;
    if(record.generationSource==='trace' && record.generationStatus!=='published')throw new EvaluationAssetError('数据集尚未完成生成发布',409);
    const release=requireCoreDatasetContext().snapshots.get(id)?.release_id;
    if(!release)throw new EvaluationAssetError('缺少数据集发布记录',409);
    const content=publishedDatasetContent(record);
    return {record,release,content};
  },options);
}

async function evaluatorSource(id:string) {
  const {actor,options}=requireCoreControlContext();
  return runWithCoreEvaluatorActor(actor,async()=>{
    const cards=await readCoreEvaluators() as EvaluatorCard[];
    const snapshot=requireCoreEvaluatorContext().snapshot!;
    const card=cards.find(c=>c.id===id) || presetEvaluators.find(c=>c.id===id);
    return {cards,card,etag:snapshot.etag,release:snapshot.releases.find(r=>r.evaluator_id===id)?.release_id};
  },options);
}

export async function assetVersionView(user:string,kind:AssetKind,businessId:string,versionId?:string):Promise<AssetView> {
  let content:Record<string,unknown>|undefined, release:string|undefined;
  if(kind==='agent')content=agentDefinition(businessId);
  if(kind==='dataset'){
    const source=await datasetSource(businessId);
    content=source?.content;release=source?.release;
  }
  if(kind==='evaluator'){
    const source=await evaluatorSource(businessId);
    if(source.card)content=evaluatorVersionContent(source.card);
    release=source.release;
  }
  if(kind==='dataset'||(kind==='evaluator'&&businessId.startsWith('custom-'))){
    let pending:string[];
    try{
      pending=await versionRpc<string[]>('history',user,kind,businessId,{sourceRelease:release});
    }catch(error){
      if(!(error instanceof EvaluationAssetError)||error.status!==404||content)throw error;
      pending=[];
    }
    for(const historicalRelease of pending){
      let definition=historicalRelease===release?content:undefined;
      if(!definition){
        const previous=await versionRpc<AgentDatasetRecord|EvaluatorCard>('historical-content',user,kind,businessId,{sourceRelease:release,historicalRelease});
        if(kind==='dataset'){
          const dataset=previous as AgentDatasetRecord;
          if(dataset.generationSource==='trace'&&dataset.generationStatus!=='published')continue;
          definition=publishedDatasetContent(dataset);
        }else definition=evaluatorVersionContent(previous);
      }
      await versionRpc('ensure',user,kind,businessId,{sourceRelease:release,historicalRelease,version:versionSpec(kind,definition,'existing')});
    }
  }else if(content)await versionRpc('ensure',user,kind,businessId,{version:versionSpec(kind,content,'existing'),sourceRelease:release});
  return versionRpc<AssetView>('view',user,kind,businessId,{versionId});
}

export async function mutateAsset(user:string,body:Record<string,unknown>) {
  const action=String(body.action || ''), businessId=String(body.businessId || '');
  if(action==='agent-publish'){
    const note=String(body.note || '').trim(),requestId=String(body.requestId || '');
    if(!note||note.length>2000||!requestId||requestId.length>200)throw new EvaluationAssetError('请填写版本变更说明及提交标识');
    const id=agentAssetBusinessId(String(body.platform || ''),String(body.agentName || ''));
    const content={...agentDefinition(id),changeDescription:note,declarationId:requestId,...(body.externalVersion?{externalVersion:String(body.externalVersion).slice(0,200)}:{})};
    return versionRpc<AssetPublication>('publish',user,'agent',id,{version:versionSpec('agent',content,'declaration',note)});
  }
  if(action==='evaluator-publish'){
    if(!businessId.startsWith('custom-'))throw new EvaluationAssetError('预置评估器只读',403);
    const source=await evaluatorSource(businessId);
    if(!source.card)throw new EvaluationAssetError('评估器不存在',404);
    const submitted=body.card as EvaluatorCard|undefined;
    if(submitted?.id!==businessId)throw new EvaluationAssetError('评估器标识不匹配');
    const card={...source.card,...submitted,id:businessId,source:'custom'} as EvaluatorCard;
    validateEvaluatorPublication(card,source.cards.filter(c=>c.id!==businessId));
    const [normalized]=await normalizeEvaluatorSkillCards(user,[card],[source.card]);
    await assetVersionView(user,'evaluator',businessId);
    const result=await versionRpc<AssetPublication>('publish',user,'evaluator',businessId,{sourceRelease:source.release,listEtag:source.etag,revision:body.revision,baseVersion:body.baseVersion,card:normalized,version:versionSpec('evaluator',evaluatorVersionContent(normalized),'publication',String(body.note || ''))});
    const {invalidateCustomEvaluatorCache,syncCustomEvaluatorRegisteredAgents}=await import('@/lib/engine/evaluation/custom-llm-evaluator');
    invalidateCustomEvaluatorCache();
    await syncCustomEvaluatorRegisteredAgents(user,source.cards.map(c=>c.id===businessId?normalized:c)).catch(()=>undefined);
    return result;
  }
  if(!['draft-create','case-save','case-revert','draft-discard','dataset-publish'].includes(action))throw new EvaluationAssetError('不支持的资产操作');
  const source=await datasetSource(businessId);
  if(!source)throw new EvaluationAssetError('数据集不存在',404);
  if(body.expectedEtag!==undefined && body.expectedEtag!==source.record._storageEtag)throw new EvaluationAssetError('数据集已变化，请刷新后重试',409,'ASSET_CONFLICT');
  const view=await assetVersionView(user,'dataset',businessId);
  if(view.readOnly)throw new EvaluationAssetError('数据集只读',403);
  const fields={sourceRelease:source.release,revision:Number(body.revision)};
  if(action==='draft-create'||action==='draft-discard')return versionRpc(action,user,'dataset',businessId,fields);
  const draft=view.draft;
  if(!draft||draft.revision!==fields.revision)throw new EvaluationAssetError('草稿已变化，请刷新后重试',409,'ASSET_CONFLICT');
  if(action==='dataset-publish'){
    const cases=await validateDraftCases(draft.content,source.record);
    return versionRpc('publish',user,'dataset',businessId,{...fields,dataset:{...source.record,cases,fields:draft.content.fields},version:versionSpec('dataset',draft.content,'publication',String(body.note || ''))});
  }
  const caseId=String(body.caseId || '');
  if(!caseId)throw new EvaluationAssetError('Case 标识无效');
  const baseId=view.versions.find(v=>v.version===draft.baseVersion)?.id;
  const base=baseId && (await versionRpc<AssetView>('view',user,'dataset',businessId,{versionId:baseId})).selectedVersion;
  if(!base)throw new EvaluationAssetError('草稿基线版本缺失',409);
  const originals=base.content.cases as DatasetCase[], cases=[...draft.content.cases as DatasetCase[]];
  const index=cases.findIndex(c=>c.id===caseId);
  const originalIndex=originals.findIndex(c=>c.id===caseId);
  let replacement:DatasetCase|null;
  if(action==='case-save'){
    const value=normalizedDraftCase(body.case,caseId);
    replacement=value?(await validateDraftCases({cases:[value]},source.record))[0] as DatasetCase:null;
  }else replacement=originals[originalIndex] || null;
  if(replacement && index>=0)cases[index]=replacement;
  else if(replacement){
    const next=originalIndex>=0 && originals.slice(originalIndex+1).find(c=>cases.some(item=>item.id===c.id));
    const at=action==='case-revert'&&next?cases.findIndex(c=>c.id===next.id):cases.length;
    cases.splice(at,0,replacement);
  }else if(index>=0)cases.splice(index,1);
  else throw new EvaluationAssetError('Case 不存在',404);
  const content={...draft.content,cases,...(source.record.generationSource==='trace'?{}:{fields:withEvaluatorCatalogFields(base.content.fields as DatasetField[],cases)})};
  return versionRpc('draft-save',user,'dataset',businessId,{...fields,contentJson:canonicalAssetJson(content)});
}
