'use client';
import type { DiagnosisRun } from '@/lib/api/modules/diagnosis/diagnosis';
import { DiagnosisRunDetail } from './workbench/DiagnosisRunDetail';
/** Protocol tasks and archived PR711 tasks share the same workbench. */
export function DiagnosisProtocolReport({projectId,run,reload}:{projectId:string;run:DiagnosisRun;reload():void}) {
 return <DiagnosisRunDetail projectId={projectId} runId={run.id} initialRun={run} reload={reload}/>;
}
