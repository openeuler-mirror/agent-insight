import { clientMessage, createUiError } from '../../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../../shared/json-request';

export type RasValue = boolean | number | string | null;
export interface RasField {
  key: string;
  label: string;
  labelZh?: string;
  type: 'boolean' | 'integer' | 'number' | 'string' | 'enum';
  format?: 'http-url';
  required?: boolean;
  min?: number;
  max?: number;
  description?: string;
  options?: string[];
}
export interface RasConfigSchema {
  platform: string;
  configVersion: string;
  title: string;
  defaults: Record<string, RasValue>;
  sections: { key: string; title: string; titleZh?: string; description?: string; fields: RasField[] }[];
}
interface RasDeliveryError { code: string; message: string }
interface RasDelivery {
  status: string;
  configRef?: string | null;
  configVersion?: string | null;
  error?: RasDeliveryError | null;
}
export interface RasConfigView {
  clientId: string;
  platform: string;
  revision: number;
  effectiveConfig: Record<string, unknown>;
  fieldSources: Record<string, 'builtin' | 'client_override'>;
  delivery: RasDelivery;
}
interface RasSave {
  expectedRevision: number;
  overrideDiff: Record<string, RasValue>;
  sync: boolean;
}
interface RasMutationResult {
  status: string;
  revision?: number;
  sync?: { status: 'failed'; error: RasDeliveryError };
}

const base = '/v1/platform/reliability';
const configPath = (clientId: string, suffix = '') => `${base}/clients/${encodeURIComponent(clientId)}/config${suffix}`;
const invalid = () => createUiError("web.errors.clientRasConfig.apiResponseError", "WEB_API_RESPONSE_ERROR");

export function createClientRasConfigApi(transport: typeof fetch = fetch) {
  async function mutation(path: string, method: 'POST' | 'PUT' | 'DELETE', signal?: AbortSignal, body?: object) {
    const response = await requestResponse(transport, path, signal, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const result = await response.json().catch(() => undefined) as RasMutationResult | undefined;
    if (typeof result?.status !== 'string') throw invalid();
    return result;
  }

  return {
    async schema(platform: string, signal?: AbortSignal): Promise<RasConfigSchema> {
      const data = await requestJson(transport, `${base}/config-schemas/${encodeURIComponent(platform)}`, signal) as RasConfigSchema | undefined;
      if (data?.platform !== platform || !Array.isArray(data.sections) || !data.defaults) throw invalid();
      return data;
    },
    async read(clientId: string, platform: string, signal?: AbortSignal): Promise<RasConfigView> {
      const data = await requestJson(transport, `${configPath(clientId)}?${new URLSearchParams({ platform })}`, signal) as RasConfigView | undefined;
      if (data?.clientId !== clientId || data.platform !== platform || !Number.isSafeInteger(data.revision) ||
          !data.effectiveConfig || !data.fieldSources || typeof data.delivery?.status !== 'string') throw invalid();
      return data;
    },
    save(clientId: string, platform: string, input: RasSave, signal?: AbortSignal) {
      return mutation(`${configPath(clientId)}?${new URLSearchParams({ platform })}`, 'PUT', signal, input);
    },
    reset(clientId: string, platform: string, revision: number, signal?: AbortSignal) {
      const params = new URLSearchParams({ platform, expectedRevision: String(revision) });
      return mutation(`${configPath(clientId)}?${params}`, 'DELETE', signal);
    },
    sync(clientId: string, platform: string, configRef?: string, signal?: AbortSignal) {
      const params = new URLSearchParams({ platform });
      return mutation(`${configPath(clientId, '/sync')}?${params}`, 'POST', signal, configRef ? { configRef } : {});
    },
  };
}

function fieldValue(config: Record<string, unknown>, key: string, fallback: RasValue): RasValue {
  let value: unknown = config;
  for (const part of key.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return fallback;
    value = (value as Record<string, unknown>)[part];
  }
  return value === null || ['number', 'boolean', 'string'].includes(typeof value) ? value as RasValue : fallback;
}

export function rasDraft(schema: RasConfigSchema, effectiveConfig: Record<string, unknown>): Record<string, RasValue> {
  return Object.fromEntries(schema.sections.flatMap(section => section.fields.map(field => [
    field.key, fieldValue(effectiveConfig, field.key, schema.defaults[field.key] ?? null),
  ])));
}

function normalize(field: RasField, raw: RasValue): { value: RasValue } | { error: string } {
  if (field.type === 'boolean') return typeof raw === 'boolean' ? { value: raw } : { error: clientMessage('web.errors.client-ras-config.chooseBoolean') };
  if (raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return field.required ? { error: clientMessage('web.errors.client-ras-config.required') } : { value: field.type === 'number' || field.type === 'integer' ? null : '' };
  }
  if (field.type === 'number' || field.type === 'integer') {
    const value = typeof raw === 'string' ? Number(raw) : raw;
    if (typeof value !== 'number' || !Number.isFinite(value)) return { error: clientMessage('web.errors.client-ras-config.numeric') };
    if (field.type === 'integer' && !Number.isInteger(value)) return { error: clientMessage('web.errors.client-ras-config.integer') };
    if (field.min !== undefined && value < field.min) return { error: clientMessage('web.errors.ras.min', { min: field.min }) };
    if (field.max !== undefined && value > field.max) return { error: clientMessage('web.errors.ras.max', { max: field.max }) };
    return { value };
  }
  if (typeof raw !== 'string') return { error: clientMessage('web.errors.client-ras-config.text') };
  if (field.options?.length && !field.options.includes(raw)) return { error: clientMessage('web.errors.client-ras-config.option') };
  if (field.format === 'http-url') {
    const value = raw.trim();
    let url: URL | undefined;
    try { url = new URL(value); } catch {}
    if (!url || !/^https?:\/\//i.test(value) || !url.hostname || url.username || url.password) {
      return { error: clientMessage('web.errors.client-ras-config.url') };
    }
    return { value };
  }
  return { value: raw };
}

export function buildRasOverride(schema: RasConfigSchema, draft: Record<string, RasValue>) {
  const errors: { key: string; message: string }[] = [];
  const entries: [string, RasValue][] = [];
  for (const section of schema.sections) {
    for (const field of section.fields) {
      if (!Object.hasOwn(draft, field.key)) continue;
      const result = normalize(field, draft[field.key]);
      if ('error' in result) errors.push({ key: field.key, message: result.error });
      else if (result.value !== (schema.defaults[field.key] ?? null)) entries.push([field.key, result.value]);
    }
  }
  return { diff: Object.fromEntries(entries), errors };
}
