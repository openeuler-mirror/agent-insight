/**
 * Defines the contract that resolves external user names to platform accounts.
 *
 * @packageDocumentation
 */
export interface IntegrationAccount {
  /** Name of the account. */
  username: string;
  /** Principal of the account. */
  principalId: string;
  /** `true` for an administrator account. */
  admin: boolean;
  /** `true` when the account is disabled. */
  disabled: boolean;
}

/**
 * Resolves the account of an external user name.
 *
 * @remarks
 * Caller: `packages/core/project-auth/application/installation-account.ts`.
 */
export interface IntegrationAccountService {
  /**
   * Resolves the account for an external username, creating a passwordless account when it does not exist.
   * This is not a read-only lookup: callers that must not create accounts should use the session-based account APIs.
   *
   * @param username - user name to resolve; 1 to 128 characters, starting with a letter or a digit
   * @returns the existing or new account; administrators and disabled accounts are returned with their flags
   * @throws {ApplicationError} ACCOUNT_USERNAME_INVALID - the user name is malformed
   * @throws {ApplicationError} ACCOUNT_NOT_FOUND - the account could not be created
   */
  resolveOrCreate(username: string): Promise<IntegrationAccount>;
}
