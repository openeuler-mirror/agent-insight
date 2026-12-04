import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AccountCaptureKeys } from '../../interfaces/account-session-service';

type CaptureAccount = { username: string; revision: number };

export function createAccountCaptureKeys(
  secret: string, projectId: string, lookup: (principalId: string) => Promise<CaptureAccount | undefined>,
): AccountCaptureKeys {
  const sign = (body: string) => createHmac('sha256', secret).update(JSON.stringify(['account-capture-v1', projectId, body])).digest();
  return {
    async issue(principalId: string) {
      const account = await lookup(principalId);
      if (!account) return;
      const body = Buffer.from(JSON.stringify([principalId, account.revision])).toString('base64url');
      return 'aic1_' + body + '.' + sign(body).toString('base64url');
    },
    async verify(key: string | undefined) {
      const match = /^aic1_([A-Za-z0-9_-]{1,512})\.([A-Za-z0-9_-]{43})$/.exec(key ?? '');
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
