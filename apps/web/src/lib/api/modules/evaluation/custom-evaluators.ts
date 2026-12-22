import { createUiError } from '../../../../i18n/client-message';
import { requestResponse } from '../../shared/json-request';

export type EvaluatorSkill =
  | { kind: 'library'; name: string; version: number; sourceOwner?: string | null }
  | { kind: 'local'; name: string; importToken: string }
  | { kind: 'snapshot'; name: string; snapshotHash: string; source?: EvaluatorSkillSource };

type EvaluatorSkillSource =
  | { kind: 'library'; version: number; sourceOwner?: string | null }
  | { kind: 'local'; folder?: string };

export interface EvaluatorPoint {
  label: string;
  note?: string;
}

export interface CustomEvaluator {
  id: string;
  name: string;
  description: string;
  category: 'res' | 'traj';
  status: 'draft' | 'ready';
  evaluatorType: 'LLM' | 'Code';
  pointsDef?: EvaluatorPoint[];
  llmConfig?: { systemPrompt: string; userPrompt?: string; model?: string; skills?: EvaluatorSkill[] };
  codeConfig?: { language: 'python' | 'javascript'; scoreMode: '0-100' | '0-1' | 'pass-fail'; sourceCode: string };
}

interface Collection {
  evaluators: CustomEvaluator[];
  revision: string;
}

export interface EvaluatorVersionView {
  versions: { id: string; version: number; note?: string }[];
  selected: { id: string; version: number; evaluator: CustomEvaluator };
  publishedVersion?: number;
  revision: string;
  readOnly: boolean;
}

export interface EvaluatorSkillFile {
  path: string;
  size: number;
  text: boolean;
}

interface PackageFiles {
  files: EvaluatorSkillFile[];
  file?: { path: string; content?: string; isText: boolean; size: number; truncated?: boolean };
}

export const evaluatorVariables = ['input', 'dataset_input', 'output', 'reference_output', 'trajectory'] as const;

export function openEvaluatorCatalogueChannel(projectId: string) {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return undefined;
  return new BroadcastChannel('evaluation:custom-evaluators:' + projectId);
}

function notifyEvaluatorCatalogueChanged<T>(projectId: string, result: T): T {
  const channel = openEvaluatorCatalogueChannel(projectId);
  channel?.postMessage(null);
  channel?.close();
  return result;
}

export function createCustomEvaluatorApi(transport: typeof fetch = fetch) {
  const base = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation/user-evaluators';
  const member = (projectId: string, id: string) => base(projectId) + '/' + encodeURIComponent(id);

  async function request<T>(path: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
    const response = await requestResponse(transport, path, signal, init);
    const body: unknown = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object') throw createUiError("web.errors.customEvaluators.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  function fileSearch(path?: string, version?: string) {
    const query = new URLSearchParams();
    if (path) query.set('path', path);
    if (version) query.set('version', version);
    return query.size ? '?' + query : '';
  }

  return {
    list(projectId: string, signal?: AbortSignal) {
      return request<Collection>(base(projectId), undefined, signal);
    },
    replace(projectId: string, evaluators: CustomEvaluator[], revision: string, signal?: AbortSignal) {
      return request<Collection>(base(projectId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': revision },
        body: JSON.stringify({ evaluators }),
      }, signal).then(result => notifyEvaluatorCatalogueChanged(projectId, result));
    },
    readVersion(projectId: string, id: string, version?: string, signal?: AbortSignal) {
      return request<EvaluatorVersionView>(member(projectId, id) + '/versions' + fileSearch(undefined, version), undefined, signal);
    },
    publish(projectId: string, id: string, evaluator: CustomEvaluator, view: EvaluatorVersionView, note: string, signal?: AbortSignal) {
      return request<EvaluatorVersionView>(member(projectId, id) + '/publications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'If-Match': view.revision },
        body: JSON.stringify({ evaluator, baseVersion: view.selected.version, note }),
      }, signal).then(result => notifyEvaluatorCatalogueChanged(projectId, result));
    },
    importSkill(projectId: string, files: File[], signal?: AbortSignal) {
      const form = new FormData();
      for (const file of files) {
        form.append('files', file, file.name);
        form.append('paths', file.webkitRelativePath);
      }
      return request<{ name: string; importToken: string; files: EvaluatorSkillFile[] }>(base(projectId) + '/skill-imports', { method: 'POST', body: form }, signal);
    },
    importFiles(projectId: string, token: string, path?: string, signal?: AbortSignal) {
      return request<PackageFiles>(base(projectId) + '/skill-imports/' + encodeURIComponent(token) + '/files' + fileSearch(path), undefined, signal);
    },
    savedFiles(projectId: string, id: string, name: string, version?: string, path?: string, signal?: AbortSignal) {
      return request<PackageFiles>(member(projectId, id) + '/skills/' + encodeURIComponent(name) + '/files' + fileSearch(path, version), undefined, signal);
    },
  };
}
