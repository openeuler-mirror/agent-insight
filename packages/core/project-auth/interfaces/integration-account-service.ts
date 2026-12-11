export interface IntegrationAccount {
  username: string;
  principalId: string;
  admin: boolean;
  disabled: boolean;
}

export interface IntegrationAccountService {
  /**
   * Resolves the account for an external username, creating a passwordless account when it does not exist.
   * This is not a read-only lookup: callers that must not create accounts should use the session-based account APIs.
   */
  resolveOrCreate(username: string): Promise<IntegrationAccount>;
}
