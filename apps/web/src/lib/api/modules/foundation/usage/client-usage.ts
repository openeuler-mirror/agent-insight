import { createUiError } from '../../../../../i18n/client-message';
import { requestResponse } from '../../../shared/json-request';

export interface ClientUsageEvent {
  eventId: string;
  occurredAt?: string;
  featureKey: string;
  eventKey: string;
  route?: string;
}

export function createClientUsageApi(transport: typeof fetch = fetch) {
  return {
    async collect(events: ClientUsageEvent[]) {
      const response = await requestResponse(transport, '/v1/access/usage/events', undefined, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        keepalive: true, body: JSON.stringify({ events }),
      });
      const result = await response.json().catch(() => undefined) as { accepted: number; dropped: number } | undefined;
      if (!result || ![result.accepted, result.dropped].every(value => Number.isInteger(value) && value >= 0)) {
        throw createUiError("web.errors.clientUsage.apiResponseError", "WEB_API_RESPONSE_ERROR");
      }
      return result;
    },
  };
}

export function reportClientUsage(featureKey: string, eventKey: string) {
  if (typeof window === 'undefined' || typeof crypto.randomUUID !== 'function') return;
  void createClientUsageApi().collect([{
    eventId: crypto.randomUUID(), occurredAt: new Date().toISOString(), featureKey, eventKey, route: window.location.pathname,
  }]).catch(() => {});
}
