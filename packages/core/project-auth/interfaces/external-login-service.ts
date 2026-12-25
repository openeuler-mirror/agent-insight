import type { ProjectIdentity } from './access-service';
import type { AccountLogin, AccountSessionLifetime } from './account-session-service';

export type ExternalLoginMode = 'organization' | 'idaas_oauth';

export interface ExternalLoginFixtureService {
  begin(mode: ExternalLoginMode, returnTo?: string): { state: string; binding: string };
  identify(mode: ExternalLoginMode, input: {
    state: string; binding?: string; username: string; password: string;
  }): Promise<string>;
  acceptCallback(mode: ExternalLoginMode, input: {
    state?: string; binding?: string; code?: string;
  }): { returnTo: string; login?: AccountLogin; completion?: string };
  complete(completion?: string): AccountLogin;
  restore(session?: string): AccountLogin;
}

export interface NativeExternalIdentityService extends AccountSessionLifetime {
  readonly mode: ExternalLoginMode;
  readonly origin: string;
  readonly organizationCookie?: string;
  authenticate(session: string, targetProject: string): Promise<ProjectIdentity>;
  restore(session: string): Promise<AccountLogin>;
  organizationLogin(returnTo?: string): string;
  identifyOrganization(cookie: string): Promise<AccountLogin>;
  beginIdaas(returnTo?: string): Promise<{ binding: string; url: string }>;
  callbackIdaas(input: { state?: string; binding?: string; code?: string; denied: boolean }): Promise<{ completion: string; returnTo: string }>;
  completeIdaas(completion?: string): Promise<AccountLogin>;
}
