import { ApplicationError } from '../common/errors/runtime';
import type { ErrorCategory } from '../common/errors/error-code';
import type { PublishRasConfig, RasPlatform, RasValue } from './device-management-service';

export function deviceManagementError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

function invalid(): never {
  throw deviceManagementError('DEVICE_MANAGEMENT_INVALID', 'invalid-input', 'Invalid device configuration request.');
}

export function rasPlatform(input: unknown): RasPlatform {
  if (input === 'opencode' || input === 'openjiuwen' || input === 'xiaoo') return input;
  return invalid();
}

export function deviceRevision(value: unknown): number {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  return invalid();
}

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  return input as Record<string, unknown>;
}

export function parseRasSave(input: unknown): PublishRasConfig {
  const data = object(input);
  if (Object.keys(data).length !== 3 || typeof data.sync !== 'boolean') invalid();
  const override = Object.entries(object(data.overrideDiff));
  if (override.some(([, value]) => value !== null && !['boolean', 'string', 'number'].includes(typeof value))) invalid();
  return { expectedRevision: deviceRevision(data.expectedRevision), sync: data.sync, overrideDiff: Object.fromEntries(override) as Record<string, RasValue> };
}

export function parseRasSync(input: unknown) {
  const data = object(input);
  if (Object.keys(data).some(key => key !== 'configRef') ||
      (data.configRef !== undefined && (typeof data.configRef !== 'string' || !data.configRef.trim()))) invalid();
  return data.configRef as string | undefined;
}

export function parseClientId(segment: string) {
  try {
    const text = decodeURIComponent(segment);
    if (/^[A-Za-z0-9_-]{1,128}$/.test(text)) return text;
  } catch {}
  return invalid();
}
