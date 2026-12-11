export interface InstallationAccount {
  username: string;
  principalId: string;
  captureKey: string;
}

export interface InstallationAccountService {
  /**
   * Binds a username to a platform account that may install collectors without a login session.
   * Creates the account when needed, rejects administrators and disabled accounts, and issues the capture key.
   */
  authorize(username: string): Promise<InstallationAccount>;
}
