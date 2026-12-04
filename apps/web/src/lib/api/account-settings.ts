import { clientMessage, createUiError } from '../../i18n/client-message';
import { allowsHttpLoopbackAccount } from './account-transport';
import { ApiRequestError, type ApiError } from '../errors/api-request';
import { requestJson } from './json-request';

export interface AccountSummary {
  username: string;
  isAdmin: boolean;
  hasPassword: boolean;
  disabled: boolean;
  createdAt: string | null;
  passwordUpdatedAt: string | null;
}

type PasswordMode = 'change' | 'setup';
export interface ActivationCredential { username: string; initialPassword: string }
type SkipReason = 'invalid' | 'exists' | 'admin_confirmation_required';
export interface AccountImportResult {
  created: ActivationCredential[];
  skipped: { username: string; reason: SkipReason }[];
}
const skipReasons: readonly SkipReason[] = ['invalid', 'exists', 'admin_confirmation_required'];

function activationCredential(value: Partial<ActivationCredential> | null): ActivationCredential {
  if (typeof value?.username !== 'string' || typeof value.initialPassword !== 'string' || !value.initialPassword) throw responseError();
  return { username: value.username, initialPassword: value.initialPassword };
}

const accountsPath = '/v1/access/admin/accounts';
const passwordPath = '/v1/auth/password';

function accountPath(username: string): string {
  if (!username || username === '.' || username === '..') throw createUiError("web.errors.accountSettings.invalidAccount", "WEB_INVALID_ACCOUNT");
  return `${accountsPath}/${encodeURIComponent(username)}`;
}

function responseError() {
  return createUiError("web.errors.accountSettings.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

function isAccountSummary(value: Partial<AccountSummary> | null): value is AccountSummary {
  return typeof value?.username === 'string' && typeof value.isAdmin === 'boolean' &&
    typeof value.hasPassword === 'boolean' && typeof value.disabled === 'boolean' &&
    (value.createdAt === null || typeof value.createdAt === 'string') &&
    (value.passwordUpdatedAt === null || typeof value.passwordUpdatedAt === 'string');
}

export function createAccountSettingsClient(
  transport: typeof fetch = fetch, protocol = globalThis.location?.protocol, hostname = globalThis.location?.hostname,
) {
  async function write(path: string, method: 'POST' | 'DELETE', payload: object | undefined, signal?: AbortSignal) {
    if (protocol !== 'https:' &&
        (path !== passwordPath || !await allowsHttpLoopbackAccount(transport, protocol, hostname, signal))) {
      throw createUiError("web.errors.accountSettings.httpsRequired", "WEB_HTTPS_REQUIRED");
    }

    let response: Response;
    try {
      response = await transport(path, {
        method, signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        ...(payload && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw createUiError("web.errors.accountSettings.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    if (response.ok) return response;
    if (!response.ok) {
      const details: Partial<ApiError> | undefined = await response.json().catch(() => undefined);
      if (typeof details?.code === 'string' && typeof details.error_id === 'string' && typeof details.request_id === 'string' &&
          typeof details.retryable === 'boolean') {
        const message = details.code === 'CURRENT_PASSWORD_INVALID' ? clientMessage('web.errors.account-settings.incorrectPassword') :
          details.code === 'INVALID_PASSWORD' ? clientMessage('web.errors.account-settings.invalidNewPassword') :
          details.code.toLowerCase() === 'admin_confirmation_required' ? clientMessage('web.errors.account-settings.confirmAdmin') : clientMessage('web.errors.account-settings.actionFailed');
        throw new ApiRequestError(response.status, {
          code: details.code, error_id: details.error_id, request_id: details.request_id, retryable: details.retryable, message,
        });
      }
    }
    throw createUiError("web.errors.accountSettings.apiResponseError.5", "WEB_API_RESPONSE_ERROR", { status: response.status });
  }

  async function writeWithoutContent(path: string, method: 'POST' | 'DELETE', payload: object | undefined, signal?: AbortSignal) {
    const response = await write(path, method, payload, signal);
    if (response.status !== 204) throw responseError();
  }

  return {
    async createAccount(username: string, acknowledgeAdmin: boolean, signal?: AbortSignal) {
      const response = await write(accountsPath, 'POST', { username, acknowledgeAdmin }, signal);
      const data = await response.json().catch(() => undefined);
      if (response.status !== 201 || typeof data?.adminGranted !== 'boolean') throw responseError();
      return { ...activationCredential(data), adminGranted: data.adminGranted as boolean };
    },
    async importAccounts(usernames: string[], signal?: AbortSignal): Promise<AccountImportResult> {
      const response = await write(accountsPath + '/batch', 'POST', { usernames }, signal);
      const data = await response.json().catch(() => undefined) as Partial<AccountImportResult> | undefined;
      if (!Array.isArray(data?.created) || !Array.isArray(data.skipped)) throw responseError();
      const skipped = data.skipped.map(item => {
        if (typeof item?.username !== 'string' || !skipReasons.includes(item.reason)) throw responseError();
        return { username: item.username, reason: item.reason };
      });
      return { created: data.created.map(activationCredential), skipped };
    },
    async listAccounts(signal?: AbortSignal) {
      const data = await requestJson(transport, accountsPath, signal) as { accounts?: unknown[]; currentUsername?: unknown } | null;
      if (!Array.isArray(data?.accounts) || typeof data.currentUsername !== 'string' ||
          !data.accounts.every(value => isAccountSummary(value as AccountSummary))) throw responseError();

      const accounts = (data.accounts as AccountSummary[]).map(({ username, isAdmin, hasPassword, disabled, createdAt, passwordUpdatedAt }) =>
        ({ username, isAdmin, hasPassword, disabled, createdAt, passwordUpdatedAt }),
      );
      return { accounts, currentUsername: data.currentUsername };
    },
    async getPasswordMode(signal?: AbortSignal): Promise<PasswordMode> {
      const data = await requestJson(transport, passwordPath, signal) as { mode?: unknown } | null;
      if (data?.mode !== 'change' && data?.mode !== 'setup') throw responseError();
      return data.mode;
    },
    changePassword(newPassword: string, currentPassword?: string, signal?: AbortSignal) {
      return writeWithoutContent(passwordPath, 'POST', { newPassword, ...(currentPassword !== undefined && { currentPassword }) }, signal);
    },
    resetPassword(username: string, password: string, signal?: AbortSignal) {
      return writeWithoutContent(accountPath(username) + '/reset-password', 'POST', { password }, signal);
    },
    disableAccount(username: string, signal?: AbortSignal) {
      return writeWithoutContent(accountPath(username), 'DELETE', undefined, signal);
    },
  };
}
