import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AccountScopedKeys } from '../../interfaces/account-session-service';
import type { CaptureAccountLookup } from '../../interfaces/internal/account-credentials';

export function createAccountCaptureKeys(
  secret: string, projectId: string, lookup: CaptureAccountLookup,
) {
  return createAccountScopedKeys(secret, projectId, lookup, 'aic1_', 'account-capture-v1');
}

export function createAccountDeviceInstallKeys(
  secret: string, projectId: string, lookup: CaptureAccountLookup,
) {
  return createAccountScopedKeys(secret, projectId, lookup, 'aii1_', 'account-device-install-v1');
}

function createAccountScopedKeys(
  secret: string, projectId: string, lookup: CaptureAccountLookup, prefix: string, purpose: string,
): AccountScopedKeys {
  const format = new RegExp('^' + prefix + '([A-Za-z0-9_-]{1,512})\\.([A-Za-z0-9_-]{43})$');
  const sign = (body: string) => createHmac('sha256', secret).update(JSON.stringify([purpose, projectId, body])).digest();
  return {
    async issue(principalId: string) {
      const account = await lookup(principalId);
      if (!account) return;
      const body = Buffer.from(JSON.stringify([principalId, account.revision])).toString('base64url');
      return prefix + body + '.' + sign(body).toString('base64url');
    },
    async verify(key: string | undefined) {
      const match = format.exec(key ?? '');
      if (!match) return;
      const [, body, signature] = match;
      const received = Buffer.from(signature, 'base64url');
      if (!timingSafeEqual(received, sign(body)) || received.toString('base64url') !== signature) return;
      const [principalId, revision] = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as [string, number];
      const account = await lookup(principalId);
      if (account?.revision !== revision) return;
      return { projectId, workspaceId: projectId, principalId, username: account.username };
    },
  };
}
