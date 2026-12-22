import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ErrorCategory } from '../../../foundation/common/errors/error-code';
import { ApplicationError } from '../../../foundation/common/errors/runtime';
import { registerTransactions } from '../../../foundation/storage/runtime/operation-host';
import { defineStatement as stmt } from '../../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import { defaultAccountSessionPolicy } from '../../interfaces/account-session-service';
import type { AccountLogin, AccountProvision, AccountSummary } from '../../interfaces/account-session-service';
import type { LocalAccountSessions, LocalAccountSettings } from '../../interfaces/internal/account-credentials';
import { createPostgresProjectMembership } from './postgres-project-membership';

type AccountKey = Pick<LocalAccountSettings, 'projectId'> & { username: string };
type SessionKey = Pick<LocalAccountSettings, 'projectId'> & { digest: string };
type PasswordVerifier = { password_salt: Buffer; password_hash: Buffer };
type AccountRow = PasswordVerifier & {
  username: string; principal_id: string; is_admin: boolean; needs_password_setup: boolean; disabled: boolean;
  revision: number; created_at: Date; password_updated_at: Date | null;
};
type LoginWindow = { window_start: Date; attempts: number };
type SessionRow = { username: string; revision: number; password_setup: boolean };

const accountFields =
  'username,principal_id,password_salt,password_hash,is_admin,needs_password_setup,disabled,revision,created_at,password_updated_at';
const accountWhere = 'project_id=$1 AND username=$2';
const accountParams = ({ projectId, username }: AccountKey) => [projectId, username];
const lookup = stmt<'read', AccountKey, AccountRow>('read', 'access.local-account.lookup',
  'SELECT ' + accountFields + ' FROM platform_local_accounts WHERE ' + accountWhere, accountParams);
// Username integration accounts stay passwordless until an administrator resets a password, and still need capture keys.
const captureAccount = stmt<'read', { projectId: string; principalId: string }, Pick<AccountRow, 'username' | 'revision'>>(
  'read', 'access.local-account.capture', `SELECT username,revision FROM platform_local_accounts
    WHERE project_id=$1 AND principal_id=$2 AND NOT disabled`,
  input => [input.projectId, input.principalId]);
const integrationAccount = stmt<'read', AccountKey, Pick<AccountRow, 'username' | 'principal_id' | 'is_admin' | 'disabled'>>(
  'read', 'access.local-account.integration', `SELECT username,principal_id,is_admin,disabled
    FROM platform_local_accounts WHERE ${accountWhere}`, accountParams);
const lock = stmt<'lock', AccountKey, AccountRow>('lock', 'access.local-account.lock',
  'SELECT ' + accountFields + ' FROM platform_local_accounts WHERE ' + accountWhere, accountParams);
const list = stmt<'read', string, Omit<AccountRow, keyof PasswordVerifier>>('read', 'access.local-account.list',
  `SELECT username,principal_id,is_admin,needs_password_setup,disabled,revision,created_at,password_updated_at
    FROM platform_local_accounts WHERE project_id=$1 ORDER BY username`, projectId => [projectId]);
const insert = stmt<'write', AccountKey & PasswordVerifier & { admin: boolean }, never>('write', 'access.local-account.insert',
  `INSERT INTO platform_local_accounts(project_id,username,password_salt,password_hash,is_admin,needs_password_setup,password_updated_at,principal_id)
    VALUES ($1,$2,$3,$4,$5,NOT $5::boolean,CASE WHEN $5::boolean THEN CURRENT_TIMESTAMP ELSE NULL END,$6)
    ON CONFLICT DO NOTHING`, input => [...accountParams(input), input.password_salt, input.password_hash, input.admin, principalForUsername(input.username)]);
const rotate = stmt<'write', AccountKey & PasswordVerifier & { initial: boolean }, AccountRow>('write', 'access.local-account.password',
  `UPDATE platform_local_accounts SET password_salt=$3,password_hash=$4,needs_password_setup=$5,
    password_updated_at=CASE WHEN $5::boolean THEN NULL ELSE CURRENT_TIMESTAMP END,revision=revision+1
    WHERE ${accountWhere} RETURNING ${accountFields}`,
  input => [...accountParams(input), input.password_salt, input.password_hash, input.initial]);
const disable = stmt<'write', AccountKey, never>('write', 'access.local-account.disable',
  'UPDATE platform_local_accounts SET disabled=TRUE,revision=revision+1 WHERE ' + accountWhere, accountParams);

const sessionParams = ({ projectId, digest }: SessionKey) => [projectId, digest];
const readCredential = stmt<'read', SessionKey, SessionRow>('read', 'access.local-session.lookup',
  `SELECT username,revision,password_setup FROM platform_local_sessions
    WHERE project_id=$1 AND encoded_digest=$2 AND expires_at>statement_timestamp()`, sessionParams);
const authenticateCredential = stmt<'read', SessionKey, AccountRow>('read', 'access.local-session.authenticate',
  `SELECT ${accountFields.split(',').map(field => 'a.' + field).join(',')}
    FROM platform_local_accounts a JOIN platform_local_sessions s
      ON (a.project_id,a.username,a.revision,a.needs_password_setup)=(s.project_id,s.username,s.revision,s.password_setup)
    WHERE s.project_id=$1 AND s.encoded_digest=$2 AND s.expires_at>statement_timestamp() AND NOT a.disabled`, sessionParams);
const readLifetime = stmt<'read', SessionKey, { expires_at: Date; checked_at: Date }>('read', 'access.local-session.lifetime',
  `SELECT s.expires_at,clock_timestamp() AS checked_at
    FROM platform_local_sessions s JOIN platform_local_accounts a
      ON (a.project_id,a.username,a.revision)=(s.project_id,s.username,s.revision)
    WHERE s.project_id=$1 AND s.encoded_digest=$2 AND s.expires_at>clock_timestamp()
      AND NOT s.password_setup AND NOT a.needs_password_setup AND NOT a.disabled`, sessionParams);
const renewSession = stmt<'write', SessionKey & { idle: number }, never>('write', 'access.local-session.renew',
  `UPDATE platform_local_sessions SET expires_at=LEAST(absolute_expires_at,clock_timestamp()+($3::integer*interval '1 second'))
    WHERE project_id=$1 AND encoded_digest=$2 AND NOT password_setup
      AND absolute_expires_at IS NOT NULL AND expires_at>clock_timestamp()`, input => [...sessionParams(input), input.idle]);
const createSession = stmt<'write', SessionKey & SessionRow & { idle: number; max: number }, never>('write', 'access.local-session.create',
  `INSERT INTO platform_local_sessions(project_id,encoded_digest,username,revision,password_setup,expires_at,absolute_expires_at)
    VALUES ($1,$2,$3,$4,$5,clock_timestamp()+($6::integer*interval '1 second'),clock_timestamp()+($7::integer*interval '1 second'))`,
  input => [...sessionParams(input), input.username, input.revision, input.password_setup, input.idle, input.max]);
const revokeSessions = stmt<'write', AccountKey, never>('write', 'access.local-session.revoke',
  'DELETE FROM platform_local_sessions WHERE ' + accountWhere, accountParams);
const expireSessions = stmt<'write', string, never>('write', 'access.local-session.expire',
  'DELETE FROM platform_local_sessions WHERE project_id=$1 AND expires_at<=CURRENT_TIMESTAMP', projectId => [projectId]);

const reserveAttempt = stmt<'write', string, LoginWindow>('write', 'access.local-login.reserve',
  `INSERT INTO platform_local_login_limits AS previous (project_id,window_start,attempts)
    VALUES ($1,date_trunc('minute',CURRENT_TIMESTAMP),1)
    ON CONFLICT (project_id) DO UPDATE SET window_start=excluded.window_start,
      attempts=CASE WHEN previous.window_start=excluded.window_start THEN previous.attempts+1 ELSE 1 END
    WHERE previous.window_start<excluded.window_start OR
      (previous.window_start=excluded.window_start AND previous.attempts<20)
    RETURNING window_start,attempts`, projectId => [projectId], {
    sql: `INSERT INTO platform_local_login_limits(project_id,window_start,attempts) VALUES ($1,DATE_FORMAT(CURRENT_TIMESTAMP, '%Y-%m-%d %H:%i:00'),1)
      RETURNING window_start,attempts`,
    onDuplicate: `UPDATE platform_local_login_limits
      SET attempts=IF(window_start=DATE_FORMAT(CURRENT_TIMESTAMP, '%Y-%m-%d %H:%i:00'),attempts+1,1),window_start=DATE_FORMAT(CURRENT_TIMESTAMP, '%Y-%m-%d %H:%i:00')
      WHERE project_id=$1 AND (window_start<DATE_FORMAT(CURRENT_TIMESTAMP, '%Y-%m-%d %H:%i:00') OR (window_start=DATE_FORMAT(CURRENT_TIMESTAMP, '%Y-%m-%d %H:%i:00') AND attempts<20))
      RETURNING window_start,attempts`
  });
const refundAttempt = stmt<'write', { projectId: string; window: Date }, never>('write', 'access.local-login.refund',
  `UPDATE platform_local_login_limits SET attempts=attempts-1
    WHERE project_id=$1 AND window_start=$2 AND attempts>0`, input => [input.projectId, input.window], { utcParams: [2] });

export const accountLocalSessionPrefix = 'account-local.';
const tokenPattern = /^account-local\.[A-Za-z0-9_-]{43}$/;

function error(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

const unauthorized = () => error('AUTH_REQUIRED', 'unauthenticated', 'The account credentials are invalid or expired.');
const forbiddenProject = () => error('PROJECT_FORBIDDEN', 'forbidden', 'Project access is forbidden.');
const duplicateAccount = () => error('ACCOUNT_ALREADY_EXISTS', 'conflict', 'Account already exists.');
const missingAccount = () => error('ACCOUNT_NOT_FOUND', 'not-found', 'Account not found.');
const normalizeUsername = (value: string) => {
  const username = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._+@-]{0,127}$/.test(username) ? username : undefined;
};

function validatePassword(username: string, password: string) {
  if (password.length < 8 || password.length > 128 || password.toLowerCase() === username) {
    throw error('INVALID_PASSWORD', 'invalid-input', 'Choose a password between 8 and 128 characters that differs from the username.');
  }
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (failure, key) => failure ? reject(failure) : resolve(key));
  });
}

async function hash(password: string): Promise<PasswordVerifier> {
  const salt = randomBytes(16);
  return { password_salt: salt, password_hash: await derive(password, salt) };
}

async function matches(password: string, expected: PasswordVerifier) {
  return timingSafeEqual(await derive(password, expected.password_salt), expected.password_hash);
}

function fingerprint(value: string) {
  return createHash('sha256').update(value).digest('base64url');
}

function principalForUsername(username: string) {
  return username.length <= 120 ? 'account:' + username : 'account-id:' + fingerprint(username);
}

function accountSummary(row: Omit<AccountRow, keyof PasswordVerifier>): AccountSummary {
  return { username: row.username, isAdmin: row.is_admin, disabled: row.disabled, hasPassword: true,
    createdAt: row.created_at.toISOString(), passwordUpdatedAt: row.password_updated_at?.toISOString() ?? null };
}

export function createPostgresAccountSessions(runner: TransactionRunner<WorkspaceContext>, settings: LocalAccountSettings): LocalAccountSessions {
  const operations = registerTransactions(runner, 'workspace', 'project-auth.local-accounts');
  const runLookupAdministrator = operations.snapshot('lookup-administrator', db => db.query(lookup, adminKey));
  const runProvisionAdministrator = operations.transaction('provision-administrator', async (db, _context, password: PasswordVerifier) => {
    await db.execute(insert, { ...adminKey, ...password, admin: true });
    const [created] = await db.query(lookup, adminKey);
    if (!created?.is_admin) throw new Error('Local account administrator differs from persisted configuration.');
  });
  const sessionPolicy = settings.sessionPolicy ?? defaultAccountSessionPolicy;
  async function lifetime(db: ReadSession, key: SessionKey) {
    const [row] = await db.query(readLifetime, key);
    if (!row) throw unauthorized();
    return row.expires_at.getTime() - row.checked_at.getTime();
  }
  const runLifetime = operations.snapshot('session-lifetime', (db, _context, key: SessionKey) => lifetime(db, key));
  const runRenew = operations.transaction('renew-session', async (db, _context, key: SessionKey) => {
    await db.execute(renewSession, { ...key, idle: sessionPolicy.idleSeconds });
    return lifetime(db, key);
  });
  const runAuthenticate = operations.snapshot('authenticate', (db, _context, session: string) => authorized(db, session));
  const runCaptureAccount = operations.snapshot('capture-account', async (db, _context, principalId: string) =>
    (await db.query(captureAccount, { projectId, principalId }))[0]);
  const runIntegrationLookup = operations.snapshot('integration-account-lookup', (db, _context, key: AccountKey) =>
    db.query(integrationAccount, key));
  const runResolveIntegration = operations.transaction('resolve-integration-account', async (
    db, _context, key: AccountKey, passwordFields: PasswordVerifier,
  ) => {
    await db.execute(insert, { ...key, ...passwordFields, admin: false });
    const [account] = await db.query(integrationAccount, key);
    if (!account) throw missingAccount();
    return account;
  });
  const runLogin = operations.transaction('reserve-login-attempt', async db => {
    const [reserved] = (await db.execute(reserveAttempt, projectId)).rows;
    if (reserved?.attempts === 1) await db.execute(expireSessions, projectId);
    return reserved;
  });
  const runLoginLookup = operations.snapshot('login-lookup', (db, _context, key: AccountKey) => db.query(lookup, key));
  const runIssueLoginSession = operations.transaction('issue-login-session', async (
    db, _context, window: LoginWindow, key: AccountKey, account: AccountRow,
  ) => {
    await db.execute(refundAttempt, { projectId, window: window.window_start });
    const [current] = await db.lockRows(lock, key, 'exclusive');
    if (!current || current.disabled || current.revision !== account.revision) throw unauthorized();
    return issue(db, current);
  });
  const runPasswordMode = operations.snapshot('password-mode', async (
    db, _context, session: string,
  ) => (await authorized(db, session, true)).needs_password_setup ? 'setup' : 'change');
  const runChangePassword = operations.snapshot('change-password', (db, _context, session: string) => authorized(db, session, true));
  const runRotatePassword = operations.transaction('rotate-password', async (db, _context, session: string, passwordFields: PasswordVerifier) => {
    const current = await lockAuthorized(db, session, true);
    const key = { projectId, username: current.username };
    const [updated] = (await db.execute(rotate, { ...key, ...passwordFields, initial: false })).rows;
    await db.execute(revokeSessions, key);
    return issue(db, updated);
  });
  const runListAccounts = operations.snapshot('list-accounts', async (db, _context, session: string) => {
    const current = requireAdmin(await authorized(db, session));
    return { currentUsername: current.username, accounts: (await db.query(list, projectId)).map(accountSummary) };
  });
  const runRequireAdmin = operations.snapshot('require-admin', async (db, _context, session: string) => requireAdmin(await authorized(db, session)));
  const runProvisionAccount = operations.transaction('provision-account', async (db, _context, session: string, prepared: Prepared) => {
    requireAdmin(await lockAuthorized(db, session));
    if (!await provision(db, prepared)) throw duplicateAccount();
    return prepared.provision;
  });
  const runProvisionAccounts = operations.transaction('provision-accounts', async (
    db, _context, session: string, names: { value: string; username: string | undefined; }[],
    prepared: Map<string, Prepared>,
  ) => {
    requireAdmin(await lockAuthorized(db, session));
    const created: AccountProvision[] = [];
    const skipped: { username: string; reason: 'invalid' | 'exists' }[] = [];
    for (const { value, username } of names) {
      const candidate = username ? prepared.get(username) : undefined;
      if (!username) skipped.push({ username: value, reason: 'invalid' });
      else if (candidate && await provision(db, candidate)) {
        created.push(candidate.provision);
        prepared.delete(username);
      } else skipped.push({ username: value, reason: 'exists' });
    }
    return { created, skipped };
  });
  const runDisableAccount = operations.transaction('disable-account', async (db, _context, session: string, username: string) => {
    const actor = requireAdmin(await lockAuthorized(db, session));
    const account = await target(db, username);
    if (actor.username === account.username) throw error('ACCOUNT_SELF_DISABLE', 'conflict', 'You cannot disable the current account.');
    const key = { projectId, username: account.username };
    await db.execute(disable, key);
    await db.execute(revokeSessions, key);
  });
  const runApplyPasswordReset = operations.transaction('apply-password-reset', async (
    db, _context, session: string, normalized: string, passwordFields: PasswordVerifier,
  ) => {
    requireAdmin(await lockAuthorized(db, session));
    const account = await target(db, normalized);
    const key = { projectId, username: account.username };
    await db.execute(rotate, { ...key, ...passwordFields, initial: true });
    await db.execute(revokeSessions, key);
  });

  const { projectId } = settings;
  const administrator = normalizeUsername(settings.administrator);
  if (!administrator) throw new Error('Invalid local account administrator username.');
  validatePassword(administrator, settings.password);
  const operationContext = (): WorkspaceContext => ({ projectId, workspaceId: projectId, principalId: 'local-accounts', requestId: randomUUID() });
  const adminKey = { projectId, username: administrator };
  const dummy = { password_salt: randomBytes(16), password_hash: randomBytes(32) };
  let bootstrap: Promise<void> | undefined;

  async function initialize() {
    const [current] = await runLookupAdministrator(operationContext());
    if (current?.is_admin) return;
    const password = await hash(settings.password);
    await runProvisionAdministrator(operationContext(), password);
  }

  function ensureAccount() {
    return bootstrap ??= initialize().catch(cause => {
      bootstrap = undefined;
      throw cause;
    });
  }

  function sessionKey(session: string): SessionKey {
    if (!tokenPattern.test(session)) throw unauthorized();
    return { projectId, digest: fingerprint(session) };
  }

  async function authorized(db: ReadSession, session: string, passwordSetup = false) {
    const [account] = await db.query(authenticateCredential, sessionKey(session));
    if (!account || (!passwordSetup && account.needs_password_setup)) throw unauthorized();
    return account;
  }

  async function lockAuthorized(db: WriteSession, session: string, passwordSetup = false) {
    const key = sessionKey(session);
    const [credential] = await db.query(readCredential, key);
    if (!credential || (!passwordSetup && credential.password_setup)) throw unauthorized();
    await db.lockRows(lock, { projectId, username: credential.username }, 'exclusive');
    return authorized(db, session, passwordSetup);
  }

  function requireAdmin(account: AccountRow) {
    if (!account.is_admin) throw error('ACCOUNT_ADMIN_REQUIRED', 'forbidden', 'Administrator access is required.');
    return account;
  }

  async function target(db: WriteSession, username: string) {
    const [account] = await db.lockRows(lock, { projectId, username: normalizeUsername(username) ?? '' }, 'exclusive');
    if (!account || account.disabled) throw missingAccount();
    return account;
  }

  async function issue(db: WriteSession, account: AccountRow): Promise<AccountLogin> {
    const session = accountLocalSessionPrefix + randomBytes(32).toString('base64url');
    const passwordSetup = account.needs_password_setup;
    const maxAgeSeconds = passwordSetup ? 600 : sessionPolicy.maxSeconds;
    await db.execute(createSession, { ...sessionKey(session), username: account.username,
      revision: account.revision, password_setup: passwordSetup, idle: passwordSetup ? 600 : sessionPolicy.idleSeconds, max: maxAgeSeconds });
    return { state: passwordSetup ? 'password_setup' : 'authenticated', session, maxAgeSeconds };
  }

  async function prepare(username: string, initialPassword = randomBytes(18).toString('base64url')) {
    validatePassword(username, initialPassword);
    return { provision: { username, initialPassword, adminGranted: false }, password: await hash(initialPassword) };
  }

  type Prepared = Awaited<ReturnType<typeof prepare>>;
  async function provision(db: WriteSession, { provision, password }: Prepared) {
    const result = await db.execute(insert, { projectId, username: provision.username, ...password, admin: false });
    return Boolean(result.affectedRows);
  }

  return {
    sessionPolicy,
    sessionRemainingMs(session, renew) {
      return (renew ? runRenew : runLifetime)(operationContext(), sessionKey(session));
    },
    membership: createPostgresProjectMembership(runner, projectId, ensureAccount),
    captureAccount: principalId => runCaptureAccount(operationContext(), principalId),
    integration: {
      async resolveOrCreate(rawUsername) {
        await ensureAccount();
        const username = normalizeUsername(rawUsername);
        if (!username) throw error('ACCOUNT_USERNAME_INVALID', 'invalid-input', 'Invalid account username.');
        const key = { projectId, username };
        const row = (await runIntegrationLookup(operationContext(), key))[0]
          ?? await runResolveIntegration(operationContext(), key, (await prepare(username)).password);
        return { username: row.username, principalId: row.principal_id, admin: row.is_admin, disabled: row.disabled };
      },
    },
    async authenticate(session, requestedProject) {
      await ensureAccount();
      const account = await runAuthenticate(operationContext(), session);
      if (requestedProject !== projectId) throw forbiddenProject();
      return { projectId, workspaceId: projectId, principalId: account.principal_id };
    },
    async login(submittedUsername, password) {
      await ensureAccount();
      const window = await runLogin(operationContext());
      if (!window) throw error('AUTH_RATE_LIMITED', 'capacity', 'Too many attempts. Try again in a minute.');
      const key = { projectId, username: normalizeUsername(submittedUsername) ?? '' };
      const [account] = await runLoginLookup(operationContext(), key);
      if (!await matches(password, account ?? dummy) || !account || account.disabled) throw unauthorized();
      return runIssueLoginSession(operationContext(), window, key, account);
    },
    async passwordMode(session) {
      return runPasswordMode(operationContext(), session);
    },
    async changePassword(session, password, currentPassword) {
      const before = await runChangePassword(operationContext(), session);
      validatePassword(before.username, password);
      if (!before.needs_password_setup && (!currentPassword || !await matches(currentPassword, before))) {
        throw error('CURRENT_PASSWORD_INVALID', 'unauthenticated', 'The current password is invalid.');
      }
      const passwordFields = await hash(password);
      return runRotatePassword(operationContext(), session, passwordFields);
    },
    async listAccounts(session) {
      return runListAccounts(operationContext(), session);
    },
    async createAccount(session, input) {
      await runRequireAdmin(operationContext(), session);
      const username = normalizeUsername(input.username);
      if (!username) throw error('ACCOUNT_USERNAME_INVALID', 'invalid-input', 'Invalid account username.');
      const prepared = await prepare(username, input.password);
      return runProvisionAccount(operationContext(), session, prepared);
    },
    async importAccounts(session, usernames) {
      await runRequireAdmin(operationContext(), session);
      const names = usernames.map(value => ({ value, username: normalizeUsername(value) }));
      const pending = new Set(names.flatMap(({ username }) => username ? [username] : []));
      const prepared = new Map<string, Prepared>();
      for (const username of pending) prepared.set(username, await prepare(username));
      return runProvisionAccounts(operationContext(), session, names, prepared);
    },
    async disableAccount(session, username) {
      await runDisableAccount(operationContext(), session, username);
    },
    async resetPassword(session, username, password) {
      await runRequireAdmin(operationContext(), session);
      const normalized = normalizeUsername(username);
      if (!normalized) throw missingAccount();
      validatePassword(normalized, password);
      const passwordFields = await hash(password);
      await runApplyPasswordReset(operationContext(), session, normalized, passwordFields);
    },
    hasAdminRole: principalId => principalId === principalForUsername(administrator),
  };
}
