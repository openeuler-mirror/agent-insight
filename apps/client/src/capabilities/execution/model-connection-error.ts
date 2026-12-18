import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { deviceExecutionFailures } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';

export function modelConnectionError(value: unknown) {
  const error = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const text = [value, error.type, error.name, error.code, error.message].filter(item => typeof item === 'string').join(' ');
  const code = /CERTIFICATE_VERIFICATION_ERROR|CERTIFICATE_VERIFY_FAILED|CERT_HAS_EXPIRED|SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE/i.test(text)
    ? 'DEVICE_MODEL_TLS_FAILED'
    : /\b(?:APIConnectionError|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|provider\.transport)\b/i.test(text)
      ? 'DEVICE_MODEL_CONNECTION_FAILED' : undefined;
  if (code) return new ApplicationError({ code, category: 'upstream-failure', safeMessage: deviceExecutionFailures[code], retryable: false });
}
