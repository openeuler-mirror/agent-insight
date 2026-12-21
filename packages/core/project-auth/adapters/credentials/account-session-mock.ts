import { createHash, randomBytes, scrypt as derive, scryptSync, timingSafeEqual } from 'node:crypto';
import { ApplicationError } from '../../../foundation/common/errors/runtime';
import type { ErrorCategory } from '../../../foundation/common/errors/error-code';
import { defaultAccountSessionPolicy } from '../../interfaces/account-session-service';
import type { AccountLogin, AccountSessionService, AccountSummary } from '../../interfaces/account-session-service';
import type { LocalAccountSettings } from '../../interfaces/internal/account-credentials';

interface Password {
  salt: Buffer;
  hash: Buffer;
}
interface Account {
  summary: AccountSummary;
  password: Password;
  initial: boolean;
  revision: number;
}
interface Session {
  username: string;
  revision: number;
  setup: boolean;
  expires: number;
  deadline: number;
}

function error(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}
const unauthorized = () => error('AUTH_REQUIRED', 'unauthenticated', 'The account credentials are invalid or expired.');
const notFound = () => error('ACCOUNT_NOT_FOUND', 'not-found', 'Account not found.');
const timestamp = () => new Date().toISOString();

function usernameOf(value: string) {
  const username = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._+@-]{0,127}$/.test(username) ? username : undefined;
}

function hash(password: string): Password {
  const salt = randomBytes(16);
  return { salt, hash: scryptSync(password, salt, 32) };
}

async function matches(password: string, reference: Password) {
  const key = await new Promise<Buffer>((resolve, reject) =>
    derive(password, reference.salt, 32, (failure, key) => failure ? reject(failure) : resolve(key)));
  return timingSafeEqual(key, reference.hash);
}

function checkPassword(username: string, password: string) {
  if (password.length < 8 || password.length > 128 || password.toLowerCase() === username) {
    throw error('INVALID_PASSWORD', 'invalid-input', 'Choose a password between 8 and 128 characters that differs from the username.');
  }
}

function fingerprint(session: string) {
  return createHash('sha256').update(session).digest('base64url');
}

export const accountMockSessionPrefix = 'account-mock.';

export function createAccountSessionMock(config: LocalAccountSettings) {
  const sessionPolicy = config.sessionPolicy ?? defaultAccountSessionPolicy;
  const admin = usernameOf(config.administrator);
  if (!admin) throw new Error('Invalid Mock administrator username');
  checkPassword(admin, config.password);
  const accounts = new Map<string, Account>();
  const sessions = new Map<string, Session>();
  let failureWindow = { ends: 0, count: 0 };

  function insert(username: string, value: string, isAdmin: boolean, initial: boolean) {
    checkPassword(username, value);
    accounts.set(username, { summary: {
      username, isAdmin, hasPassword: true, disabled: false, createdAt: timestamp(), passwordUpdatedAt: initial ? null : timestamp(),
    }, password: hash(value), initial, revision: 0 });
  }
  insert(admin, config.password, true, false);
  const dummy = hash(randomBytes(32).toString('base64url'));

  function sessionFor(account: Account): AccountLogin {
    const now = Date.now();
    for (const [key, item] of sessions) if (item.expires <= now) sessions.delete(key);
    const session = accountMockSessionPrefix + randomBytes(32).toString('base64url');
    const setup = account.initial;
    const maxAgeSeconds = setup ? 600 : sessionPolicy.maxSeconds;
    sessions.set(fingerprint(session), { username: account.summary.username, revision: account.revision,
      setup, expires: now + (setup ? 600 : sessionPolicy.idleSeconds) * 1000, deadline: now + maxAgeSeconds * 1000 });
    return { state: setup ? 'password_setup' : 'authenticated', session, maxAgeSeconds };
  }

  function authorized(session: string, allowSetup = false) {
    const state = sessions.get(fingerprint(session));
    if (!state || state.expires <= Date.now() || (!allowSetup && state.setup)) throw unauthorized();
    const account = accounts.get(state.username);
    if (!account || account.summary.disabled || state.revision !== account.revision) throw unauthorized();
    return account;
  }

  function administrator(session: string) {
    const account = authorized(session);
    if (!account.summary.isAdmin) throw error('ACCOUNT_ADMIN_REQUIRED', 'forbidden', 'Administrator access is required.');
    return account;
  }

  function target(username: string) {
    const account = accounts.get(usernameOf(username) ?? '');
    if (!account || account.summary.disabled) throw notFound();
    return account;
  }

  function provision(username: string, existingPassword?: string) {
    const initialPassword = existingPassword ?? randomBytes(18).toString('base64url');
    insert(username, initialPassword, false, true);
    return { username, initialPassword, adminGranted: false };
  }

  function rotate(account: Account, password: string, initial: boolean) {
    checkPassword(account.summary.username, password);
    account.password = hash(password);
    account.initial = initial;
    account.revision++;
    account.summary.passwordUpdatedAt = initial ? null : timestamp();
    for (const [key, session] of sessions) if (session.username === account.summary.username) sessions.delete(key);
  }

  return {
    sessionPolicy,
    sessionRemainingMs(session, renew) {
      authorized(session);
      const state = sessions.get(fingerprint(session))!;
      const now = Date.now();
      if (renew) state.expires = Math.min(state.deadline, now + sessionPolicy.idleSeconds * 1000);
      return state.expires - now;
    },
    authenticate(session, projectId) {
      const account = authorized(session);
      if (projectId !== config.projectId) throw error('PROJECT_FORBIDDEN', 'forbidden', 'Project access is forbidden.');
      return { projectId, workspaceId: projectId, principalId: 'account:' + account.summary.username };
    },
    async login(username, password) {
      const now = Date.now();
      if (now >= failureWindow.ends) failureWindow = { ends: now + 60_000, count: 0 };
      const window = failureWindow;
      if (window.count >= 20) throw error('AUTH_RATE_LIMITED', 'capacity', 'Too many attempts. Try again in a minute.');
      window.count++;
      const account = accounts.get(usernameOf(username) ?? '');
      const revision = account?.revision;
      if (!await matches(password, account?.password ?? dummy) || !account || account.summary.disabled || revision !== account.revision) throw unauthorized();
      window.count--;
      return sessionFor(account);
    },
    passwordMode(session) {
      return authorized(session, true).initial ? 'setup' : 'change';
    },
    async changePassword(session, password, current) {
      const account = authorized(session, true);
      if (!account.initial && (!current || !await matches(current, account.password))) {
        throw error('CURRENT_PASSWORD_INVALID', 'unauthenticated', 'The current password is invalid.');
      }
      authorized(session, true);
      rotate(account, password, false);
      return sessionFor(account);
    },
    listAccounts(session) {
      const account = administrator(session);
      return { currentUsername: account.summary.username, accounts: [...accounts.values()].map(item => ({ ...item.summary })) };
    },
    createAccount(session, input) {
      administrator(session);
      const username = usernameOf(input.username);
      if (!username) throw error('ACCOUNT_USERNAME_INVALID', 'invalid-input', 'Invalid account username.');
      if (accounts.has(username)) throw error('ACCOUNT_ALREADY_EXISTS', 'conflict', 'Account already exists.');
      return provision(username, input.password);
    },
    importAccounts(session, usernames) {
      administrator(session);
      const created: ReturnType<typeof provision>[] = [];
      const skipped: { username: string; reason: 'invalid' | 'exists' }[] = [];
      for (const value of usernames) {
        const username = usernameOf(value);
        if (!username) skipped.push({ username: value, reason: 'invalid' });
        else if (accounts.has(username)) skipped.push({ username: value, reason: 'exists' });
        else created.push(provision(username));
      }
      return { created, skipped };
    },
    disableAccount(session, username) {
      const actor = administrator(session);
      const account = target(username);
      if (actor === account) throw error('ACCOUNT_SELF_DISABLE', 'conflict', 'You cannot disable the current account.');
      account.summary.disabled = true;
      account.revision++;
    },
    resetPassword(session, username, password) {
      administrator(session);
      rotate(target(username), password, true);
    },
    hasAdminRole(principalId) {
      if (!principalId.startsWith('account:')) return false;
      const account = accounts.get(principalId.slice('account:'.length));
      return Boolean(account?.summary.isAdmin && !account.summary.disabled);
    },
  } satisfies AccountSessionService;
}
