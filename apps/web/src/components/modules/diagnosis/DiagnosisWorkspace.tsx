'use client';
import { useSearchParams } from 'next/navigation';
import { DiagnosisProject } from '@/lib/modules/diagnosis/project-context';
import { DiagnosisOverview } from './DiagnosisOverview';
import { DiagnosisEntry } from './DiagnosisEntry';
export function DiagnosisWorkspace({ projectId }: { projectId: string; runId?: string; executionId?: string; taskId?: string }) {
 const params = useSearchParams();
 const selected = ['runId', 'executionId', 'taskId', 'agent'].some(key => !!params.get(key));
 return <DiagnosisProject projectId={projectId}>{selected ? <DiagnosisEntry /> : <DiagnosisOverview />}</DiagnosisProject>;
}
