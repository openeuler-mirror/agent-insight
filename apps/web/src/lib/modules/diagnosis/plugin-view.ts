import type { DiagnosisRun } from '../../api/modules/diagnosis/diagnosis';
import type { TraceDiagnosisMetadata } from '../../api/modules/diagnosis/diagnosis';
import type { DiagnosisSchemaRef } from '../../../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
/** Local, trusted presentation registrations. A server descriptor cannot load executable code. */
const reportDataProfiles: Readonly<Record<string,{version: string; profile: string}>> = {
  'diagnosis-report': { version: '2', profile: 'trace-diagnosis' },
};
export function diagnosisDataProfile(report: DiagnosisSchemaRef & {renderer: string}) {
  const entry=reportDataProfiles[report.type];
  return entry?.version===report.version && entry.profile===report.renderer ? entry.profile : 'generic';
}
/** Legacy PR711 presentation adapter. The common wire protocol contains no PR711 fields. */
export function structuredDiagnosisRunView(run: DiagnosisRun): DiagnosisRun {
  if (!run.protocol || diagnosisDataProfile(run.protocol.binding.descriptor.report) !== 'trace-diagnosis') return run;
  const p=run.protocol;
  const payload=p.result?.report.payload;
  const last=p.stages.at(-1);
  const phase=String(last?.details?.phase??payload?.phase??'prepare') as TraceDiagnosisMetadata['phase'];
  const activities=p.events.filter(e=>e.type==='activity').map(e=>({
    ...(e.details??{}),phase:e.stageId==='portrait'?0:e.stageId==='scan'?1:2,message:e.message,at:Date.parse(e.at),
  }));
  const status=({queued:'queued',running:'running',completed:'done',failed:'failed',cancelled:'stopped',stopping:'stopping'} as const)[run.state];
  const meta:TraceDiagnosisMetadata={executionId:p.input.executionId??run.evidence?.[0]?.traceId??'',anchors:(p.input.options.anchors??[]) as number[],phase,status,
    artifacts:Object.fromEntries(Object.entries(p.artifacts).filter(([,v])=>v.visibility==='progress'||run.state==='completed').map(([key,v])=>[key,v.artifact])),
    updatedAt:p.events.at(-1)?.at??run.createdAt??'',activities,startedAt:p.events[0]?Date.parse(p.events[0].at):undefined,
    finishedAt:['completed','failed','cancelled'].includes(run.state)&&p.events.length?Date.parse(p.events.at(-1)!.at):undefined,
    summary:payload?.summary as unknown as TraceDiagnosisMetadata['summary']};
  return {...run,diagnosisDetails:meta};
}
