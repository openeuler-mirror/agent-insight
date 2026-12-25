import { createUiError } from '../../../../../i18n/client-message';
import { requestJson } from '../../../shared/json-request';

export type DeviceStatus = 'online' | 'offline' | 'unbound';

export interface PlatformClient {
  id: string;
  name: string;
  hostname: string | null;
  status: DeviceStatus;
  lastSeenAt: string;
  agentVersion?: string | null;
  legacy?: boolean;
  platforms: { id: string; version?: string; models?: string[] }[];
}

interface ClientListQuery {
  keyword?: string;
  status?: DeviceStatus;
  page: number;
  pageSize: number;
}

interface ClientList {
  items: PlatformClient[];
  page: number;
  pageSize: number;
  total: number;
}

export function createPlatformClientsApi(transport: typeof fetch = fetch) {
  return {
    async list(query: ClientListQuery, signal?: AbortSignal): Promise<ClientList> {
      const params = new URLSearchParams();
      if (query.keyword) params.set('keyword', query.keyword);
      if (query.status) params.set('status', query.status);
      params.set('page', String(query.page));
      params.set('pageSize', String(query.pageSize));
      const body = await requestJson(transport, `/v1/platform/reliability/clients?${params}`, signal) as ClientList | undefined;
      if (!Array.isArray(body?.items) || !Number.isSafeInteger(body.total) || body.total < 0 ||
          !Number.isSafeInteger(body.page) || body.page < 1 || !Number.isSafeInteger(body.pageSize) || body.pageSize < 1) {
        throw createUiError("web.errors.platformClients.apiResponseError", "WEB_API_RESPONSE_ERROR");
      }
      return body;
    },
  };
}
