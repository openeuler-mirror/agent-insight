import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { ApiError } from '../../../shared/errors/api-request';

export type ConfigKind = 'routing' | 'outcome' | 'combined';
export interface ExpectedSkill { skill: string; version: number | null }
export interface WeightedPoint { content: string; weight: number }
export interface EvaluationConfigInput {
  datasetType: ConfigKind;
  query?: string | null;
  skill?: string;
  skillVersion?: number | null;
  expectedSkills?: ExpectedSkill[];
  standardAnswer?: string;
  documentContent?: string;
}
export interface EvaluationConfigDraft extends EvaluationConfigInput {
  routingIntent?: string | null;
  routingAnchors?: string[];
  rootCauses?: WeightedPoint[];
  keyActions?: WeightedPoint[];
}
export interface EvaluationConfig extends EvaluationConfigDraft {
  id: string;
  standardAnswer: string;
  parseStatus: 'parsing' | 'completed' | 'failed';
  editable: boolean;
  extractedKeyActions?: (WeightedPoint & { id: string; controlFlowType: string; condition?: string; branchLabel?: string;
    loopCondition?: string; expectedMinCount?: number; expectedMaxCount?: number; skillSource?: string; groupId?: string })[] | null;
  error?: ApiError;
}

interface ConfigPage {
  items: EvaluationConfig[];
  canBackfillAll: boolean;
}
export interface RoutingBackfill {
  processed: number;
  updated: number;
  failed: number;
  remainingEstimate: number;
  results: ({ id: string; query: string } & ({ status: 'updated'; intent: string; anchors: string[] } |
    { status: 'failed'; error: ApiError }))[];
}

const invalid = () => createUiError("web.errors.evaluationConfig.apiResponseError", "WEB_API_RESPONSE_ERROR");

function parseConfig(data: unknown): EvaluationConfig {
  const item = data as EvaluationConfig | undefined;
  if (!item || typeof item.id !== 'string' || !['parsing', 'completed', 'failed'].includes(item.parseStatus)) throw invalid();
  return item;
}

export function createEvaluationConfigApi(transport: typeof fetch = fetch) {
  const base = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation';
  async function post(url: string, data: unknown, key: string, signal?: AbortSignal): Promise<unknown> {
    const multipart = data instanceof FormData;
    const response = await requestResponse(transport, url, signal, {
      method: 'POST', headers: { 'Idempotency-Key': key, ...(multipart ? {} : { 'Content-Type': 'application/json' }) },
      body: multipart ? data : JSON.stringify(data),
    });
    return response.json().catch(() => undefined);
  }
  return {
    async list(projectId: string, signal?: AbortSignal) {
      const data = await requestJson(transport, base(projectId) + '/config', signal) as ConfigPage | undefined;
      if (!Array.isArray(data?.items)) throw invalid();
      return data;
    },
    async status(projectId: string, configId: string, signal?: AbortSignal) {
      return parseConfig(await requestJson(transport, base(projectId) + '/configs/' + encodeURIComponent(configId) + '/status', signal));
    },
    async replace(projectId: string, configs: EvaluationConfigDraft[], key: string, signal?: AbortSignal) {
      const data = await post(base(projectId) + '/config', { configs }, key, signal) as { success?: boolean } | undefined;
      if (data?.success !== true) throw invalid();
    },
    async create(projectId: string, draft: EvaluationConfigInput, document: File | undefined, key: string, signal?: AbortSignal) {
      if (!document) return parseConfig(await post(base(projectId) + '/config/create', draft, key, signal));
      const form = new FormData();
      for (const [name, value] of Object.entries(draft)) {
        if (value != null) form.append(name, typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
      form.append('document', document);
      return parseConfig(await post(base(projectId) + '/config/create', form, key, signal));
    },
    async reparse(projectId: string, id: string, key: string, signal?: AbortSignal) {
      const data = await post(base(projectId) + '/config/reparse', { id }, key, signal) as { success?: boolean } | undefined;
      if (data?.success !== true) throw invalid();
    },
    async backfill(projectId: string, options: { limit: number; concurrency: number; includeCompleted: boolean; allUsers: boolean }, key: string, signal?: AbortSignal) {
      const data = await post(base(projectId) + '/config/backfill-routing', options, key, signal) as RoutingBackfill | undefined;
      if (!Array.isArray(data?.results)) throw invalid();
      return data;
    },
  };
}
