import type { ProjectIdentity } from '../access-service';
import type { AccountSessionPolicy, AccountSessionService } from '../account-session-service';
import type { IntegrationAccountService } from '../integration-account-service';
import type { ProjectMembershipService } from '../project-membership-service';

export interface CredentialVerifier {
  authenticate(credential: string | undefined, projectId: string): Promise<ProjectIdentity>;
}

export interface BootstrapCredentials {
  readonly projectId: string;
  readonly token: string;
  readonly principalId: string;
}

export interface LocalAccountSettings {
  sessionPolicy?: AccountSessionPolicy;
  projectId: string;
  administrator: string;
  password: string;
}

export interface CaptureAccount {
  username: string;
  revision: number;
}

export type CaptureAccountLookup = (principalId: string) => Promise<CaptureAccount | undefined>;

export interface LocalAccountSessions extends AccountSessionService {
  membership: ProjectMembershipService;
  captureAccount: CaptureAccountLookup;
  integration: IntegrationAccountService;
}
