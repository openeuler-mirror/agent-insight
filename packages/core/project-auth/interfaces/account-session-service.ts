/**
 * Defines the contracts for local accounts: sessions, passwords, account administration, and capture keys.
 *
 * @packageDocumentation
 */
import type { ProjectIdentity } from './access-service';

/**
 * Session issued by a sign-in or by a password change.
 */
export type AccountLogin = {
  /** `authenticated` for a full session; `password_setup` for a session that may only set the password. */
  state: 'authenticated' | 'password_setup';
  /** Opaque session token; send it back as a cookie or as a Bearer credential. */
  session: string;
  /** Lifetime of the session in seconds; 600 for `password_setup` and the configured maximum otherwise. */
  maxAgeSeconds: number;
};

/**
 * Lifetime limits of account sessions.
 */
export interface AccountSessionPolicy {
  /** Time without activity after which a session expires, in seconds. */
  readonly idleSeconds: number;
  /** Absolute lifetime of a session, in seconds. */
  readonly maxSeconds: number;
}

/** Policy used when a service is created without one: 8 hours of idle time and 7 days in total. */
export const defaultAccountSessionPolicy: AccountSessionPolicy = { idleSeconds: 28_800, maxSeconds: 604_800 };

/**
 * Session lifetime query shared by the account services.
 */
export interface AccountSessionLifetime {
  /** Session limits in force. */
  readonly sessionPolicy: AccountSessionPolicy;
  /**
   * Only explicit human activity may extend the idle deadline of a live account session.
   *
   * @param session - session token
   * @param renew - `true` to extend the idle deadline up to the absolute lifetime; allowed only for explicit human activity
   * @returns the milliseconds left until the session expires
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown, expired, or valid only for setting a password
   */
  sessionRemainingMs(session: string, renew: boolean): AccountResult<number>;
}

/**
 * One local account as an administrator sees it.
 */
export interface AccountSummary {
  /** Name the account signs in with. */
  username: string;
  /** `true` for the administrator account of the deployment. */
  isAdmin: boolean;
  /** `true` at present; no implementation returns `false`. */
  hasPassword: boolean;
  /** `true` when the account was disabled and can no longer sign in. */
  disabled: boolean;
  /** Creation time as an ISO 8601 UTC string. */
  createdAt: string;
  /** Time of the last password change as an ISO 8601 string; `null` until the first password is set. */
  passwordUpdatedAt: string | null;
}

/**
 * Account created by an administrator.
 */
export interface AccountProvision {
  /** Name of the new account, normalized to lower case. */
  username: string;
  /** Password given by the caller or generated for activation; the account must change it at its first sign-in. */
  initialPassword: string;
  /** `false` at present; a new account is never an administrator. */
  adminGranted: boolean;
}

/**
 * Issues and verifies the personal capture keys of accounts.
 *
 * @remarks
 * A key stops working when the password of its account changes or the account is disabled.
 */
export interface AccountScopedKeys {
  /**
   * Issues a capture key for an account.
   *
   * @param principalId - principal of the account
   * @returns a signed key bound to the account, or `undefined` when the principal has no enabled account
   */
  issue(principalId: string): Promise<string | undefined>;
  /**
   * Verifies a capture key.
   *
   * @param key - key presented by the caller; may be absent
   * @returns the identity and the user name of the account, or `undefined` when the key is malformed, forged, or was issued before the account changed
   */
  verify(key: string | undefined): Promise<(ProjectIdentity & { username: string }) | undefined>;
}

/** Alias of `AccountScopedKeys`. */
export type AccountCaptureKeys = AccountScopedKeys;

type AccountResult<T> = T | Promise<T>;

/**
 * Signs users in with a user name and a password, and administers local accounts.
 *
 * @remarks
 * Scope: sessions and accounts belong to the project of the deployment; account administration requires the administrator account.
 * State: a session expires after the configured idle time or absolute lifetime; every password change or disabled account invalidates the sessions of that account.
 * Caller: `apps/server/src/controllers/project-auth/accounts.ts`, `apps/server/src/http/shared/project-request.ts`.
 */
export interface AccountSessionService extends AccountSessionLifetime {
  /**
   * Returns the identity of the account that owns a session.
   *
   * @param session - session token
   * @param projectId - project the request addresses; must be the project of the deployment
   * @returns the identity of the account
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown, expired, belongs to a disabled account, or is valid only for setting a password
   * @throws {ApplicationError} PROJECT_FORBIDDEN - `projectId` differs from the project of the deployment
   * @remarks
   * Caller: `apps/server/src/http/shared/project-request.ts` uses it for every request that carries an account session.
   */
  authenticate(session: string, projectId: string): AccountResult<ProjectIdentity>;
  /**
   * Signs a user in with a user name and a password.
   *
   * @param username - name of the account
   * @param password - password of the account
   * @returns the session; its state is `password_setup` when the account must set its password first
   * @throws {ApplicationError} AUTH_RATE_LIMITED - more than 20 failed sign-ins occurred within one minute for the project
   * @throws {ApplicationError} AUTH_REQUIRED - the user name is unknown, the password is wrong, or the account is disabled
   * @remarks
   * REST: `POST /v1/auth/apikey`.
   * @example
   * ```ts
   * import type { AccountSessionService } from './account-session-service';
   *
   * declare const service: AccountSessionService;
   * declare const username: string;
   * declare const password: string;
   *
   * const login = await service.login(username, password);
   * console.log(login.state, login.maxAgeSeconds);
   * ```
   */
  login(username: string, password: string): Promise<AccountLogin>;
  /**
   * Returns whether the account of a session must set its password.
   *
   * @param session - session token; a session that is valid only for setting a password is accepted
   * @returns `setup` when the account must set its password, and `change` otherwise
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown or expired
   * @remarks
   * REST: `GET /v1/auth/password`.
   */
  passwordMode(session: string): AccountResult<'change' | 'setup'>;
  /**
   * Sets a new password for the account of a session.
   *
   * @param session - session token; a session that is valid only for setting a password is accepted
   * @param password - new password; between 8 and 128 characters and different from the user name
   * @param currentPassword - current password; required unless the account has no password yet
   * @returns a new session with the state `authenticated`
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown or expired
   * @throws {ApplicationError} INVALID_PASSWORD - the new password is too short, too long, or equals the user name
   * @throws {ApplicationError} CURRENT_PASSWORD_INVALID - the account has a password and `currentPassword` is missing or wrong
   * @remarks
   * State: every earlier session of the account stops working.
   * REST: `POST /v1/auth/password`.
   */
  changePassword(session: string, password: string, currentPassword?: string): Promise<AccountLogin>;
  /**
   * Lists every account of the deployment.
   *
   * @param session - session token of an administrator
   * @returns the name of the caller and the accounts ordered by user name, including disabled accounts
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown or expired
   * @throws {ApplicationError} ACCOUNT_ADMIN_REQUIRED - the account of the session is not the administrator
   * @remarks
   * REST: `GET /v1/access/admin/accounts`.
   */
  listAccounts(session: string): AccountResult<{ currentUsername: string; accounts: AccountSummary[] }>;
  /**
   * Creates a local account.
   *
   * @param session - session token of an administrator
   * @param input - user name, an optional password, and `acknowledgeAdmin`, which no implementation reads at present
   * @returns the new account with its initial password
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown or expired
   * @throws {ApplicationError} ACCOUNT_ADMIN_REQUIRED - the account of the session is not the administrator
   * @throws {ApplicationError} ACCOUNT_USERNAME_INVALID - the user name is malformed
   * @throws {ApplicationError} INVALID_PASSWORD - a password was given and violates the password rules
   * @throws {ApplicationError} ACCOUNT_ALREADY_EXISTS - an account with this user name exists
   * @remarks
   * REST: `POST /v1/access/admin/accounts`.
   */
  createAccount(session: string, input: { username: string; password?: string; acknowledgeAdmin?: boolean }): AccountResult<AccountProvision>;
  /**
   * Creates local accounts for several user names.
   *
   * @param session - session token of an administrator
   * @param usernames - user names to create accounts for
   * @returns the created accounts and the names that were skipped
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown or expired
   * @throws {ApplicationError} ACCOUNT_ADMIN_REQUIRED - the account of the session is not the administrator
   * @remarks
   * REST: `POST /v1/access/admin/accounts/batch`.
   */
  importAccounts(session: string, usernames: string[]): AccountResult<{
    /** Accounts that were created. */
    created: AccountProvision[];
    /** Names that were not created: `invalid` for a malformed name and `exists` for a name that is taken or repeated in the request. */
    skipped: { username: string; reason: 'invalid' | 'exists' }[];
  }>;
  /**
   * Disables an account.
   *
   * @param session - session token of an administrator
   * @param username - name of the account to disable
   * @returns a promise that resolves once the account is disabled
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown or expired
   * @throws {ApplicationError} ACCOUNT_ADMIN_REQUIRED - the account of the session is not the administrator
   * @throws {ApplicationError} ACCOUNT_NOT_FOUND - no enabled account has this user name
   * @throws {ApplicationError} ACCOUNT_SELF_DISABLE - the account is the account of the caller
   * @remarks
   * State: the sessions of the account stop working.
   * REST: `DELETE /v1/access/admin/accounts/{username}`.
   */
  disableAccount(session: string, username: string): AccountResult<void>;
  /**
   * Sets a new password for an account.
   *
   * @param session - session token of an administrator
   * @param username - name of the account
   * @param password - new password; between 8 and 128 characters and different from the user name
   * @returns a promise that resolves once the password is set
   * @throws {ApplicationError} AUTH_REQUIRED - the session is unknown or expired
   * @throws {ApplicationError} ACCOUNT_ADMIN_REQUIRED - the account of the session is not the administrator
   * @throws {ApplicationError} ACCOUNT_NOT_FOUND - no enabled account has this user name
   * @throws {ApplicationError} INVALID_PASSWORD - the new password violates the password rules
   * @remarks
   * State: the account must set a new password at its next sign-in, and its sessions stop working.
   * REST: `POST /v1/access/admin/accounts/{username}/reset-password`.
   */
  resetPassword(session: string, username: string, password: string): AccountResult<void>;
  /**
   * Tests whether a principal is the administrator of the deployment.
   *
   * @param principalId - principal to test
   * @returns whether the principal is the administrator; a disabled account is not checked
   */
  hasAdminRole(principalId: string): boolean;
}
