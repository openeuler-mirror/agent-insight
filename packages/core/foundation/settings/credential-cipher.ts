import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { CallContext } from '../common/context/call-context';

export function createCredentialCipher(keyText: string | undefined, unavailable: () => Error) {
  const key = keyText ? Buffer.from(keyText, 'base64') : undefined;
  if (key && (key.byteLength !== 32 || key.toString('base64') !== keyText)) throw new Error('Invalid PLATFORM_SETTINGS_ENCRYPTION_KEY');
  const associated = (context: CallContext, field: string) =>
    Buffer.from(JSON.stringify([context.projectId, context.principalId, field]));
  return {
    seal(context: CallContext, field: string, value: unknown) {
      if (!key) throw unavailable();
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(associated(context, field));
      const payload = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString('base64');
    },
    reveal<T>(context: CallContext, field: string, value?: string): T | undefined {
      if (!value) return undefined;
      if (!key) throw unavailable();
      try {
        const bytes = Buffer.from(value, 'base64');
        const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        cipher.setAAD(associated(context, field));
        cipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')) as T;
      } catch {
        throw unavailable();
      }
    },
  };
}
