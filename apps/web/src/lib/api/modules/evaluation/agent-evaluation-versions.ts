import { createUiError } from '../../../../i18n/client-message';
import { requestResponse } from '../../shared/json-request';

interface EvaluationAgentIdentity {
  platform: string;
  agentName: string;
}

type AgentEvaluationVersionDraft = EvaluationAgentIdentity & { note: string; externalVersion?: string };

export interface AgentEvaluationVersionRef {
  id: string;
  revision: string;
  digest: string;
}

export interface AgentEvaluationVersion extends AgentEvaluationVersionRef {
  source: 'baseline' | 'declaration';
  note?: string;
  externalVersion?: string;
  registeredAt?: string;
}

interface AgentEvaluationVersionHistory {
  agent: EvaluationAgentIdentity;
  versions: AgentEvaluationVersion[];
}

export function createAgentEvaluationVersionApi(transport: typeof fetch = fetch) {
  const path = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation/agent-versions';
  async function read<T>(response: Response): Promise<T> {
    const data = await response.json().catch(() => undefined);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw createUiError('web.errors.jsonRequest.apiResponseError', 'WEB_API_RESPONSE_ERROR', { status: response.status });
    }
    return data as T;
  }
  return {
    async list(projectId: string, agent: EvaluationAgentIdentity, signal?: AbortSignal) {
      const query = new URLSearchParams({ platform: agent.platform, agentName: agent.agentName });
      return read<AgentEvaluationVersionHistory>(await requestResponse(transport, path(projectId) + '?' + query, signal));
    },
    async register(projectId: string, draft: AgentEvaluationVersionDraft, key: string, signal?: AbortSignal) {
      return read<AgentEvaluationVersion>(await requestResponse(transport, path(projectId), signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(draft),
      }));
    },
  };
}
