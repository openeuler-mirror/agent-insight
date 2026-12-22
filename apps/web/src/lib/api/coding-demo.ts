import type { DemoAction, DemoView } from '../../../../../packages/core/coding-demo/interfaces/coding-demo-service';
import { requestResponse } from './shared/json-request';

export type { DemoAction, DemoView };
export type { DemoStep, DemoRunView } from '../../../../../packages/core/coding-demo/interfaces/types';
const root = '/v1/platform/coding-demo';
export const codingDemoDownload = (file: 'example' | 'skill' | 'optimized-skill' | 'fixed-example') => root + '/downloads/' + file;

export function createCodingDemoApi(transport: typeof fetch = fetch) {
  async function send(path: string, data?: object, signal?: AbortSignal): Promise<DemoView> {
    const response = await requestResponse(transport, root + path, signal, data && {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    return response.json();
  }
  return {
    read: (signal?: AbortSignal) => send('', undefined, signal),
    refresh: (id: string, signal?: AbortSignal) => send('/sessions/' + encodeURIComponent(id), undefined, signal),
    create: (id: string) => send('/sessions', id ? { clientId: id } : {}),
    apply: (id: string, action: DemoAction) => send('/sessions/' + encodeURIComponent(id) + '/actions', action),
  };
}
