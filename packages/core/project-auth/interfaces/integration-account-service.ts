export interface IntegrationAccount {
  username: string;
  principalId: string;
  admin: boolean;
  disabled: boolean;
}

export interface IntegrationAccountService {
  resolve(username: string): Promise<IntegrationAccount>;
}
