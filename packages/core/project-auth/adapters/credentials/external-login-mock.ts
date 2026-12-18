import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ApplicationError } from '../../../foundation/common/errors/runtime';
import { safeLoginReturnPath } from '../../validation/login-return';
import type { ProjectIdentity } from '../../interfaces/access-service';
import type { AccountLogin, AccountSessionService } from '../../interfaces/account-session-service';
import type { ExternalLoginFixtureService, ExternalLoginMode } from '../../interfaces/external-login-service';

const attemptDuration = 5 * 60_000;
const completionDuration = 60_000;
const limit = 256;
const perToken = /^[A-Za-z0-9_-]{43}$/;
const randomToken = () => randomBytes(32).toString('base64url');
const fingerprint = (value: string) => createHash('sha256').update(value).digest();
const key = (value: string) => fingerprint(value).toString('hex');

function invalidState() {
  return new ApplicationError({
    code: 'EXTERNAL_LOGIN_STATE_INVALID', category: 'unauthenticated',
    safeMessage: 'The sign-in attempt is invalid or expired.', retryable: false,
  });
}

interface Attempt {
  mode: ExternalLoginMode;
  binding: Buffer;
  returnTo: string;
  expiresAt: number;
  authorizing: boolean;
  authorization?: { code: Buffer; login: AccountLogin };
}

export function createExternalLoginFixture(
  accounts: Pick<AccountSessionService, 'login' | 'sessionPolicy'> & { authenticate(session: string, projectId: string): ProjectIdentity },
  projectId: string, now: () => number = Date.now,
): ExternalLoginFixtureService {
  const attempts = new Map<string, Attempt>();
  const completions = new Map<string, { login: AccountLogin; expiresAt: number }>();

  function reserve<T extends { expiresAt: number }>(records: Map<string, T>) {
    for (const [id, value] of records) if (value.expiresAt <= now()) records.delete(id);
    if (records.size >= limit) records.delete(records.keys().next().value!);
  }

  function boundAttempt(mode: ExternalLoginMode, state?: string, binding?: string) {
    if (!state || !binding || !perToken.test(state) || !perToken.test(binding)) throw invalidState();
    const id = key(state);
    const attempt = attempts.get(id);
    if (!attempt || attempt.expiresAt <= now() || attempt.mode !== mode ||
        !timingSafeEqual(attempt.binding, fingerprint(binding))) throw invalidState();
    return { id, attempt };
  }

  function restore(session?: string): AccountLogin {
    if (!session) throw invalidState();
    accounts.authenticate(session, projectId);
    return { state: 'authenticated', session, maxAgeSeconds: accounts.sessionPolicy.maxSeconds };
  }

  return {
    begin(mode, returnTo) {
      reserve(attempts);
      const state = randomToken();
      const binding = randomToken();
      attempts.set(key(state), { mode, binding: fingerprint(binding), returnTo: safeLoginReturnPath(returnTo),
        expiresAt: now() + attemptDuration, authorizing: false });
      return { state, binding };
    },
    async identify(mode, input) {
      const { attempt } = boundAttempt(mode, input.state, input.binding);
      if (attempt.authorizing || attempt.authorization) throw invalidState();
      attempt.authorizing = true;
      try {
        const login = await accounts.login(input.username, input.password);
        if (login.state !== 'authenticated' || boundAttempt(mode, input.state, input.binding).attempt !== attempt) throw invalidState();
        const code = randomToken();
        attempt.authorization = { login, code: fingerprint(code) };
        return code;
      } finally {
        attempt.authorizing = false;
      }
    },
    acceptCallback(mode, { state, binding, code }) {
      const { id, attempt } = boundAttempt(mode, state, binding);
      if (!code || !perToken.test(code) || !attempt.authorization ||
          !timingSafeEqual(attempt.authorization.code, fingerprint(code))) throw invalidState();
      attempts.delete(id);
      const login = restore(attempt.authorization.login.session);
      if (mode === 'organization') return { returnTo: attempt.returnTo, login };

      reserve(completions);
      const completion = randomToken();
      completions.set(key(completion), { login, expiresAt: now() + completionDuration });
      return { returnTo: attempt.returnTo, completion };
    },
    complete(completion) {
      if (!completion || !perToken.test(completion)) throw invalidState();
      const id = key(completion);
      const authorization = completions.get(id);
      completions.delete(id);
      if (!authorization || authorization.expiresAt <= now()) throw invalidState();
      return restore(authorization.login.session);
    },
    restore,
  };
}
