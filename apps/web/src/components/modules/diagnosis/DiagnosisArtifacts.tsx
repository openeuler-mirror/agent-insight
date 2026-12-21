'use client';
import type { DiagnosisRun } from '@/lib/api/modules/diagnosis/diagnosis';
import { DiagnosisRunDetail } from './workbench/DiagnosisRunDetail';
export function DiagnosisArtifacts({projectId,run,reload}:{projectId:string;run:DiagnosisRun;reload():void}) {
 return <DiagnosisRunDetail projectId={projectId} runId={run.id} initialRun={run} reload={reload}/>;
}
