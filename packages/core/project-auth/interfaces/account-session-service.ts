import type { ProjectIdentity } from './access-service';

export type AccountLogin = { state: 'authenticated' | 'password_setup'; session: string; maxAgeSeconds: number };
export interface AccountSessionPolicy {
  readonly idleSeconds: number;
  readonly maxSeconds: number;
}
export const defaultAccountSessionPolicy: AccountSessionPolicy = { idleSeconds: 28_800, maxSeconds: 604_800 };

export interface AccountSessionLifetime {
  readonly sessionPolicy: AccountSessionPolicy;
  /** Only explicit human activity may extend the idle deadline of a live account session. */
  sessionRemainingMs(session: string, renew: boolean): AccountResult<number>;
}
export interface AccountSummary {
  username: string;
  isAdmin: boolean;
  hasPassword: boolean;
  disabled: boolean;
  createdAt: string;
  passwordUpdatedAt: string | null;
}
export interface AccountProvision { username: string; initialPassword: string; adminGranted: boolean }

export interface AccountScopedKeys {
  issue(principalId: string): Promise<string | undefined>;
  verify(key: string | undefined): Promise<(ProjectIdentity & { username: string }) | undefined>;
}

export type AccountCaptureKeys = AccountScopedKeys;

type AccountResult<T> = T | Promise<T>;

export interface AccountSessionService extends AccountSessionLifetime {
  authenticate(session: string, projectId: string): AccountResult<ProjectIdentity>;
  login(username: string, password: string): Promise<AccountLogin>;
  passwordMode(session: string): AccountResult<'change' | 'setup'>;
  changePassword(session: string, password: string, currentPassword?: string): Promise<AccountLogin>;
  listAccounts(session: string): AccountResult<{ currentUsername: string; accounts: AccountSummary[] }>;
  createAccount(session: string, input: { username: string; password?: string; acknowledgeAdmin?: boolean }): AccountResult<AccountProvision>;
  importAccounts(session: string, usernames: string[]): AccountResult<{
    created: AccountProvision[];
    skipped: { username: string; reason: 'invalid' | 'exists' }[];
  }>;
  disableAccount(session: string, username: string): AccountResult<void>;
  resetPassword(session: string, username: string, password: string): AccountResult<void>;
  hasAdminRole(principalId: string): boolean;
}
