'use client';

import { DatasetCatalog } from './DatasetCatalog';
import { DatasetItems } from './DatasetItems';

export function DatasetWorkspace({ projectId, mode = 'list', id, revision, caseId, fromExperiment }: {
  projectId: string;
  mode?: 'list' | 'create' | 'detail';
  id?: string;
  revision?: string;
  caseId?: string;
  fromExperiment?: boolean;
}) {
  if (mode === 'detail' && id) return <DatasetItems key={id + ':' + (revision ?? 'latest')} projectId={projectId} id={id} revision={revision} caseId={caseId} fromExperiment={fromExperiment} />;
  return <DatasetCatalog projectId={projectId} createOnOpen={mode === 'create'} />;
}
