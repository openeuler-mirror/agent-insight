import { useEffect, useState } from 'react';
import { createEvaluationRequests, type ExperimentAgent } from '@/lib/api/modules/evaluation/evaluation-requests';

const api = createEvaluationRequests();

export function useExperimentAgentCatalog(projectId: string, enabled: boolean): readonly ExperimentAgent[] {
  const [catalog, setCatalog] = useState<{ projectId: string; agents: ExperimentAgent[] }>();
  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    void api.agents(projectId, request.signal).then(result => {
      if (!request.signal.aborted) setCatalog({ projectId, agents: result.agents });
    }).catch(() => {});
    return () => request.abort();
  }, [projectId, enabled]);
  return enabled && catalog?.projectId === projectId ? catalog.agents : [];
}
