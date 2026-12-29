import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { Logger } from '../../foundation/common/logging/logger';
import type { TraceDiagnosisRecords, StoredNativeDebugJob } from '../interfaces/internal/trace-diagnosis-records';
import type { DiagnosisRun, DiagnosisRunService, DiagnosisTaskService } from '../interfaces/diagnosis-service';
import type { DiagnosisPluginRunService } from '../interfaces/diagnosis-plugin-service';
import { diagnosisRunCapabilities } from './diagnosis-optimization-evidence';
import { pluginSubmission } from '../validation/diagnosis-plugin-input';
import { diagnosisError, diagnosisIdentifier } from '../validation/diagnosis-input';
interface Reader extends Pick<DiagnosisRunService,'getRun'> { matchesRunId(id:string):boolean }
type Projector = (job:StoredNativeDebugJob)=>DiagnosisRun;
const missing=()=>diagnosisError('DIAGNOSIS_RUN_NOT_FOUND','not-found','The diagnosis run was not found.');
/** All sources share collection semantics and task lifecycle. Bootstrap supplies implementations. */
export function createDiagnosisRuns(options:{
  records:TraceDiagnosisRecords;
  current:DiagnosisPluginRunService & Reader & {viewJob:Projector;restoreLinks(context:WorkspaceContext,run:DiagnosisRun):Promise<DiagnosisRun>;readRunArtifact(context:WorkspaceContext,run:DiagnosisRun,key:string):Promise<unknown>};
  logger:Logger;instanceId:string;
}):DiagnosisTaskService & Reader {
  const {current,records,logger,instanceId}=options;
  async function registeredKeys(context:WorkspaceContext) {
    return new Set((await current.listAnalyzers(context)).analyzers.map(item=>item.ref.key));
  }
  async function visibleRun(context:WorkspaceContext,id:string) {
    if(!current.matchesRunId(id))throw missing();
    const run=await current.getRun(context,id);
    const analyzerKey=run.protocol?.binding.descriptor.ref.key??run.analyzer?.key;
    if(analyzerKey&&!((await registeredKeys(context)).has(analyzerKey)))throw missing();
    return run;
  }
  return {
    matchesRunId:current.matchesRunId,
    startRun:(context,input,key)=>current.startRun(context,pluginSubmission(input),key),
    async getRun(context,id){
      const run=await current.restoreLinks(context,await visibleRun(context,id));
      return {...run,capabilities:diagnosisRunCapabilities(run)};
    },
    async resumeRun(context,id,key){
      await visibleRun(context,id);
      if (!current.resumeRun) throw diagnosisError('DIAGNOSIS_RESUME_UNAVAILABLE','conflict','This diagnosis cannot be resumed.');
      return current.resumeRun(context,id,key);
    },
    async listRuns(context,query){
      const limit=query.limit??100;
      if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw diagnosisError('DIAGNOSIS_INVALID_INPUT','invalid-input','Use a page size from 1 to 100.');
      const executionId=query.executionId===undefined?undefined:diagnosisIdentifier(query.executionId,'execution ID');
      let before:{at:string;id:string}|undefined;
      if(query.cursor!==undefined){try{
        if(!/^[A-Za-z0-9_-]{1,2048}$/.test(query.cursor))throw Error();
        const value=JSON.parse(Buffer.from(query.cursor,'base64url').toString('utf8'));
        if(!value||typeof value.at!=='string'||!Number.isFinite(Date.parse(value.at))||value.at.length>64||!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(value.at)||value.executionId!==(executionId??null)||typeof value.id!=='string')throw Error();
        before={at:value.at,id:diagnosisIdentifier(value.id,'cursor task ID')};
      }catch{throw diagnosisError('DIAGNOSIS_INVALID_INPUT','invalid-input','The diagnosis cursor is invalid for this query.');}}
      const analyzerKeys=[...await registeredKeys(context)];
      if(!analyzerKeys.length)return {items:[]};
      const rows=await records.listDiagnosisRuns(context,{executionId,limit,before,analyzerKeys});
      const page=rows.slice(0,limit);
      // Keep optimization point indexes identical to getRun. Bound concurrent artifact reads.
      const items: DiagnosisRun[] = [];
      for (const job of page) items.push(await current.restoreLinks(context,current.viewJob(job)));
      const last=page.at(-1);
      const nextCursor=rows.length>limit&&last?Buffer.from(JSON.stringify({at:last.cursorAt,id:last.id,executionId:executionId??null})).toString('base64url'):undefined;
      return {items,...(nextCursor&&{nextCursor})};
    },
    async stopRun(context,id){
      await visibleRun(context,id);
      return current.stopRun(context,id);
    },
    async deleteRuns(context,ids){
      if(!Array.isArray(ids)||!ids.length||ids.length>100)throw diagnosisError('DIAGNOSIS_INVALID_INPUT','invalid-input','Select from 1 to 100 diagnosis runs.');
      const entries=[...new Set(ids.map(id=>diagnosisIdentifier(id,'run ID')))].map(id=>{
        if(current.matchesRunId(id))return {id,kind:'diagnosis' as const};
        throw missing();

      });
      for(const entry of entries)await visibleRun(context,entry.id);
      const result=await records.deleteDiagnosisRuns(context,entries);
      logger.log('info','Diagnosis history deleted',{requestId:context.requestId,module:'diagnosis',instanceId},{operation:'diagnosis.delete-history',count:result.deletedIds.length});
      return result;
    },
    async getArtifact(context,id,key){
      if(!/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(key))throw diagnosisError('DIAGNOSIS_ARTIFACT_NOT_FOUND','not-found','The diagnosis artifact was not found.');
      const run=await visibleRun(context,id);
      if(run.protocol)return current.readRunArtifact(context,run,key);
      throw diagnosisError('DIAGNOSIS_ARTIFACT_NOT_FOUND','not-found','The diagnosis artifact was not found.');
    },
  };
}
