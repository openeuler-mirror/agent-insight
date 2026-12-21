import type { AccountSessionPolicy } from '../account-session-service';

export interface OrganizationIdentity {
  mode: 'organization';
  namespace: string;
  cookieName: string;
  loginUrl(redirectUri: string): string;
  identify(cookie: string): Promise<string>;
}

export interface OidcIdentity {
  mode: 'idaas_oauth';
  namespace: string;
  authorize(input: { state: string; verifier: string; nonce: string; redirectUri: string }): string;
  exchange(input: { code: string; verifier: string; nonce: string; redirectUri: string }): Promise<string>;
}

export type ExternalIdentityProvider = OrganizationIdentity | OidcIdentity;

export interface ExternalIdentitySettings {
  sessionPolicy?: AccountSessionPolicy;
  projectId: string;
  origin: string;
  provider: ExternalIdentityProvider;
}

export interface OrganizationIdentitySettings {
  loginUrl: string;
  userInfoUrl: string;
  cookieName: string;
  returnParameter?: string;
}

export interface OidcIdentitySettings {
  issuer: string;
  authorizeUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
  allowedGroups?: readonly string[];
}
