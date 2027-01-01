/**
 * Defines the contract that lets a user name install collectors without a login session.
 *
 * @packageDocumentation
 */
export interface InstallationAccount {
  /** Name of the account that was bound. */
  username: string;
  /** Principal of the account. */
  principalId: string;
  /** Personal capture key issued for the account. */
  captureKey: string;
}

/**
 * Binds a user name to a platform account for installing collectors.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/foundation/device-management/client-install-download.ts`.
 */
export interface InstallationAccountService {
  /**
   * Binds a username to a platform account that may install collectors without a login session.
   * Creates the account when needed, rejects administrators and disabled accounts, and issues the capture key.
   *
   * @param username - user name to bind; 1 to 128 characters, starting with a letter or a digit
   * @returns the bound account and its capture key
   * @throws {ApplicationError} ACCOUNT_USERNAME_INVALID - the user name is malformed
   * @throws {ApplicationError} ACCOUNT_NOT_FOUND - the account could not be created
   * @throws {ApplicationError} INSTALL_ACCOUNT_FORBIDDEN - the account is an administrator
   * @throws {ApplicationError} INSTALL_ACCOUNT_DISABLED - the account is disabled
   * @throws {ApplicationError} INSTALL_ACCOUNT_UNAVAILABLE - no capture key could be issued; retryable
   * @remarks
   * REST: `GET /v1/platform/installers/{variant}?username={username}`.
   * @example
   * ```ts
   * import type { InstallationAccountService } from './installation-account-service';
   *
   * declare const service: InstallationAccountService;
   * declare const username: string;
   *
   * const account = await service.authorize(username);
   * console.log(account.principalId === '' ? 'missing' : 'bound');
   * ```
   */
  authorize(username: string): Promise<InstallationAccount>;
}
