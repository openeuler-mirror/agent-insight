import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { AccountCaptureKeys } from '../interfaces/account-session-service';
import type { IntegrationAccountService } from '../interfaces/integration-account-service';
import type { InstallationAccount, InstallationAccountService } from '../interfaces/installation-account-service';

function installError(code: string, category: 'conflict' | 'forbidden' | 'unavailable', safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

export function createInstallationAccountService(
  accounts: IntegrationAccountService, keys: AccountCaptureKeys,
): InstallationAccountService {
  return {
    async authorize(username): Promise<InstallationAccount> {
      const account = await accounts.resolveOrCreate(username);
      if (account.admin) {
        throw installError('INSTALL_ACCOUNT_FORBIDDEN', 'conflict', 'Administrator accounts cannot be used for username installation.');
      }
      if (account.disabled) {
        throw installError('INSTALL_ACCOUNT_DISABLED', 'forbidden', 'The account is disabled.');
      }
      const captureKey = await keys.issue(account.principalId);
      if (!captureKey) {
        throw installError('INSTALL_ACCOUNT_UNAVAILABLE', 'unavailable', 'The account cannot issue a capture key.');
      }
      return { username: account.username, principalId: account.principalId, captureKey };
    },
  };
}
