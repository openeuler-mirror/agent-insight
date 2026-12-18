'use client';
import { createContext, useContext, type ReactNode } from 'react';
const Project = createContext<string>('default');
export function DiagnosisProject({ projectId, children }: { projectId: string; children: ReactNode }) { return <Project value={projectId}>{children}</Project>; }
export const useDiagnosisProject = () => useContext(Project);
export const useDiagnosisApi = () => '/v1/projects/' + encodeURIComponent(useDiagnosisProject()) + '/diagnosis/runs';
