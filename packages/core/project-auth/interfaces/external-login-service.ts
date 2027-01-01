/**
 * Defines the contracts for signing in through an external identity provider.
 *
 * @packageDocumentation
 */
import type { ProjectIdentity } from './access-service';
import type { AccountLogin, AccountSessionLifetime } from './account-session-service';

/**
 * Kind of the external identity provider of a deployment.
 *
 * @remarks
 * `organization` identifies users by a cookie of the organization. `idaas_oauth` signs users in through an OAuth 2.0 authorization code flow with PKCE.
 */
export type ExternalLoginMode = 'organization' | 'idaas_oauth';

/**
 * In-memory stand-in for an external identity provider, used to exercise the login redirects.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/project-auth/accounts.ts`, when the account mock is combined with an external login mock mode.
 */
export interface ExternalLoginFixtureService {
  /**
   * Starts a login attempt.
   *
   * @param mode - login mode to exercise
   * @param returnTo - path to return to after the login; an unsafe path is replaced
   * @returns the `state` of the attempt and the `binding` that must be presented with it
   */
  begin(mode: ExternalLoginMode, returnTo?: string): { state: string; binding: string };
  /**
   * Signs a user in within a login attempt and issues a one-time code.
   *
   * @param mode - login mode of the attempt
   * @param input - `state` and `binding` of the attempt, and the user name and password of a mock account
   * @returns a one-time code for the callback of the attempt
   * @throws {ApplicationError} EXTERNAL_LOGIN_STATE_INVALID - the attempt is unknown, expired, already in progress or authorized, or the binding does not match
   * @remarks
   * Errors: codes of the mock account sign-in pass through unchanged.
   */
  identify(mode: ExternalLoginMode, input: {
    state: string; binding?: string; username: string; password: string;
  }): Promise<string>;
  /**
   * Completes a login attempt at the callback of the identity provider.
   *
   * @param mode - login mode of the attempt
   * @param input - `state` and `binding` of the attempt, and the one-time `code` issued by `identify`
   * @returns the path to return to, with a session for the organization mode or with a one-time `completion` for the other modes
   * @throws {ApplicationError} EXTERNAL_LOGIN_STATE_INVALID - the attempt or the code is unknown, expired, or mismatched
   */
  acceptCallback(mode: ExternalLoginMode, input: {
    state?: string; binding?: string; code?: string;
  }): { returnTo: string; login?: AccountLogin; completion?: string };
  /**
   * Exchanges a one-time completion for a session.
   *
   * @param completion - one-time completion issued by `acceptCallback`
   * @returns the session of the completed login
   * @throws {ApplicationError} EXTERNAL_LOGIN_STATE_INVALID - the completion is missing, malformed, unknown, or expired
   */
  complete(completion?: string): AccountLogin;
  /**
   * Returns the session of a mock account.
   *
   * @param session - session token to restore
   * @returns the restored session with the state `authenticated`
   * @throws {ApplicationError} EXTERNAL_LOGIN_STATE_INVALID - no session was given
   * @remarks
   * Errors: codes of the mock account session pass through unchanged.
   */
  restore(session?: string): AccountLogin;
}

/**
 * Signs users in through the external identity provider of the deployment and keeps their sessions.
 *
 * @remarks
 * Scope: sessions belong to the project of the deployment; `targetProject` must name that project.
 * State: a session expires after the configured idle time or absolute lifetime; a login `state` is valid for 300 seconds and a `completion` for 60 seconds, and each can be used once.
 * Caller: `apps/server/src/controllers/project-auth/accounts.ts`, `apps/server/src/bootstrap/http.ts`.
 */
export interface NativeExternalIdentityService extends AccountSessionLifetime {
  /** Login mode of the deployment. */
  readonly mode: ExternalLoginMode;
  /** HTTPS origin of the platform that the identity provider redirects back to. */
  readonly origin: string;
  /** Name of the cookie that carries the organization identity; present in the organization mode only. */
  readonly organizationCookie?: string;
  /**
   * Returns the identity of the account that owns an external session.
   *
   * @param session - external session token
   * @param targetProject - project the request addresses; must be the project of the deployment
   * @returns the identity of the account
   * @throws {ApplicationError} AUTH_REQUIRED - the session is malformed or unknown
   * @throws {ApplicationError} PROJECT_FORBIDDEN - `targetProject` differs from the project of the deployment
   */
  authenticate(session: string, targetProject: string): Promise<ProjectIdentity>;
  /**
   * Returns the session of an external session token.
   *
   * @param session - external session token
   * @returns the session with the state `authenticated`
   * @throws {ApplicationError} AUTH_REQUIRED - the session is malformed or unknown
   * @throws {ApplicationError} PROJECT_FORBIDDEN - the project of the deployment does not match the session
   */
  restore(session: string): Promise<AccountLogin>;
  /**
   * Returns the address of the organization login page.
   *
   * @param returnTo - path to return to after the login; an unsafe path is replaced
   * @returns the address the browser is redirected to
   * @throws {ApplicationError} AUTH_REQUIRED - the deployment is not in the organization mode
   * @remarks
   * REST: `GET /v1/auth/organization`.
   */
  organizationLogin(returnTo?: string): string;
  /**
   * Signs in the user that an organization cookie identifies.
   *
   * @param cookie - value of the organization identity cookie
   * @returns the session of the identified user
   * @throws {ApplicationError} AUTH_REQUIRED - the deployment is not in the organization mode, or the cookie is empty or malformed
   * @throws {ApplicationError} IDAAS_LOGIN_FAILED - the identity provider rejects the cookie or returns an invalid subject
   * @throws {ApplicationError} EXTERNAL_IDENTITY_UNAVAILABLE - the identity provider cannot be reached; retryable
   * @remarks
   * REST: `GET /v1/auth/organization`.
   */
  identifyOrganization(cookie: string): Promise<AccountLogin>;
  /**
   * Starts an OAuth authorization code flow.
   *
   * @param returnTo - path to return to after the login; an unsafe path is replaced
   * @returns the `binding` that the callback must present and the `url` of the authorization endpoint
   * @throws {ApplicationError} AUTH_REQUIRED - the deployment is not in the `idaas_oauth` mode
   * @remarks
   * REST: `GET /v1/auth/idaas-oauth/authorize`.
   * @example
   * ```ts
   * import type { NativeExternalIdentityService } from './external-login-service';
   *
   * declare const identity: NativeExternalIdentityService;
   *
   * const { binding, url } = await identity.beginIdaas('/trace');
   * console.log(binding.length > 0, url.startsWith('https://'));
   * ```
   */
  beginIdaas(returnTo?: string): Promise<{ binding: string; url: string }>;
  /**
   * Finishes an OAuth authorization code flow at the callback of the identity provider.
   *
   * @param input - `state` and `binding` of the flow, the authorization `code`, and whether the user `denied` the consent
   * @returns a one-time `completion` to exchange for a session, and the path to return to
   * @throws {ApplicationError} EXTERNAL_LOGIN_STATE_INVALID - the flow is unknown, expired, belongs to another mode, or the binding does not match
   * @throws {ApplicationError} AUTHORIZATION_DENIED - the user denied the consent, or is not a member of an allowed group
   * @throws {ApplicationError} INVALID_CALLBACK - the authorization code is missing or malformed
   * @throws {ApplicationError} IDAAS_LOGIN_FAILED - the identity provider rejected the authorization code or issued an invalid identity token
   * @throws {ApplicationError} EXTERNAL_IDENTITY_UNAVAILABLE - the identity provider cannot be reached; retryable
   * @remarks
   * REST: `GET /v1/auth/idaas-oauth/callback`.
   */
  callbackIdaas(input: { state?: string; binding?: string; code?: string; denied: boolean }): Promise<{ completion: string; returnTo: string }>;
  /**
   * Exchanges a one-time completion for a session.
   *
   * @param completion - one-time completion issued by `callbackIdaas`
   * @returns the session of the completed login
   * @throws {ApplicationError} EXTERNAL_LOGIN_STATE_INVALID - the deployment is not in the `idaas_oauth` mode, or the completion is missing, malformed, unknown, or expired
   * @remarks
   * REST: `POST /v1/auth/idaas-oauth/complete`.
   */
  completeIdaas(completion?: string): Promise<AccountLogin>;
}
