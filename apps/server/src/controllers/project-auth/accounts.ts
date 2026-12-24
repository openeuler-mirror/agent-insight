import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccountLogin, AccountSessionService } from '../../../../../packages/core/project-auth/interfaces/account-session-service';
import type {
  ExternalLoginFixtureService, ExternalLoginMode, NativeExternalIdentityService,
} from '../../../../../packages/core/project-auth/interfaces/external-login-service';
import type { ErrorReporter } from '../../../../../packages/core/foundation/common/errors/app-error';
import { safeLoginReturnPath } from '../../../../../packages/core/project-auth/validation/login-return';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { directPlatformOrigin, json, readJsonBody, readSessionCookie } from '../../http/shared/project-request';

const sessionName = 'ai_account_session';
const setupName = 'ai_password_setup';
const adminPath = '/v1/access/admin/accounts';
const passwordPath = '/v1/auth/password';
const organizationPath = '/v1/auth/organization';
const idaasPath = '/v1/auth/idaas-oauth';
const fixturePath = '/v1/auth/external-login-fixture';
const fixtureName = 'ai_external_fixture';
const completionName = 'ai_idaas_completion';

export interface AccountsExternalFixture {
  mode: ExternalLoginMode;
  service: ExternalLoginFixtureService;
}
const unauthorized = () => new ApplicationError({
  code: 'AUTH_REQUIRED', category: 'unauthenticated', safeMessage: 'An account session is required.', retryable: false,
});

function invalid(): never {
  throw new ApplicationError({ code: 'ACCOUNT_INPUT_INVALID', category: 'invalid-input', safeMessage: 'Invalid account request.', retryable: false });
}

function session(req: IncomingMessage, includeSetup = false) {
  const credential = (includeSetup ? readSessionCookie(req, setupName) : undefined) ?? readSessionCookie(req, sessionName);
  if (!credential) throw unauthorized();
  return credential;
}

function cookie(name: string, value: string, path: string, seconds: number, sameSite: 'Strict' | 'Lax' = 'Strict', secure = true) {
  return name + '=' + encodeURIComponent(value) + '; Path=' + path + '; Max-Age=' + seconds +
    (secure ? '; Secure' : '') + '; HttpOnly; SameSite=' + sameSite;
}

function putSession(res: ServerResponse, login: AccountLogin,
  { extraCookies = [], secure = true }: { extraCookies?: string[]; secure?: boolean } = {},
) {
  res.setHeader('Set-Cookie', [
    cookie(setupName, login.state === 'password_setup' ? login.session : '', passwordPath, login.state === 'password_setup' ? login.maxAgeSeconds : 0, 'Strict', secure),
    cookie(sessionName, login.state === 'authenticated' ? login.session : '', '/', login.state === 'authenticated' ? login.maxAgeSeconds : 0, 'Strict', secure),
    cookie('obs_session', '', '/', 0, 'Strict', secure),
    ...extraCookies,
  ]);
}

function requireSameOrigin(req: IncomingMessage, origin: string) {
  if (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site') {
    throw new ApplicationError({ code: 'ACCOUNT_ORIGIN_FORBIDDEN', category: 'forbidden',
      safeMessage: 'Submit account changes from the platform origin.', retryable: false });
  }
}

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  return input as Record<string, unknown>;
}

function text(input: unknown) {
  if (typeof input !== 'string' || !input || input.length > 128) invalid();
  return input;
}

function noContent(res: ServerResponse) {
  res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
}

function redirect(res: ServerResponse, status: 302 | 303, location: string) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
}

function createExternalController({ mode, service }: AccountsExternalFixture, origin: string, maxBytes: number) {
  const organization = mode === 'organization';
  const callbackPath = organization ? organizationPath : idaasPath + '/callback';
  const stateName = organization ? 'ai_organization_state' : 'ai_idaas_state';
  const callbackCookies = [cookie(stateName, '', callbackPath, 0, 'Lax'), cookie(fixtureName, '', fixturePath, 0, 'Lax')];

  return async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const { pathname: path, searchParams: params } = url;
    if (req.method === 'POST' && path === fixturePath) {
      requireSameOrigin(req, origin);
      const input = object(await readJsonBody(req, maxBytes, 'ACCOUNT'));
      const state = text(input.state);
      try {
        const code = await service.identify(mode, { state, binding: readSessionCookie(req, fixtureName),
          username: text(input.username), password: text(input.password) });
        const query = new URLSearchParams({ state, code });
        if (organization) query.set('continue', '1');
        json(res, 200, { callback: callbackPath + '?' + query });
      } catch (cause) {
        if (cause instanceof ApplicationError && cause.definition.code === 'AUTH_RATE_LIMITED') res.setHeader('Retry-After', '60');
        throw cause;
      }
      return true;
    }
    if (!organization && req.method === 'POST' && path === idaasPath + '/complete') {
      requireSameOrigin(req, origin);
      const login = service.complete(readSessionCookie(req, completionName));
      putSession(res, login, { extraCookies: [cookie(completionName, '', idaasPath + '/complete', 0, 'Lax')] });
      json(res, 200, { state: login.state });
      return true;
    }
    if (req.method !== 'GET') return false;

    const organizationNavigation = organization && path === organizationPath && params.get('continue') === '1';
    if (path === callbackPath && (!organization || organizationNavigation && (params.has('state') || params.has('code')))) {
      try {
        const result = service.acceptCallback(mode, { state: params.get('state') ?? undefined,
          binding: readSessionCookie(req, stateName), code: params.get('code') ?? undefined });
        if (result.login) {
          putSession(res, result.login, { extraCookies: callbackCookies });
          redirect(res, 303, result.returnTo);
        } else if (result.completion) {
          res.setHeader('Set-Cookie', [...callbackCookies, cookie(completionName, result.completion, idaasPath + '/complete', 60, 'Lax')]);
          redirect(res, 303, '/login?' + new URLSearchParams({ idaas: 'complete', returnTo: result.returnTo }));
        } else throw unauthorized();
      } catch (cause) {
        if (organization || !(cause instanceof ApplicationError)) throw cause;
        const reason = cause.definition.code === 'EXTERNAL_LOGIN_STATE_INVALID' ? 'invalid_state' : 'invalid_callback';
        redirect(res, 303, '/login?' + new URLSearchParams({ idaasError: reason }));
      }
      return true;
    }

    if (organizationNavigation || !organization && path === idaasPath + '/authorize') {
      const { state, binding } = service.begin(mode, params.get('returnTo') ?? undefined);
      res.setHeader('Set-Cookie', [cookie(stateName, binding, callbackPath, 300, 'Lax'),
        cookie(fixtureName, binding, fixturePath, 300, 'Lax')]);
      redirect(res, 302, '/login?' + new URLSearchParams({ externalFixture: state }));
      return true;
    }
    if (organization && path === organizationPath) {
      if (req.headers['sec-fetch-site'] === 'cross-site') throw unauthorized();
      const login = service.restore(readSessionCookie(req, sessionName));
      putSession(res, login);
      json(res, 200, { state: login.state });
      return true;
    }
    return false;
  };
}

function rawCookie(req: IncomingMessage, name?: string) {
  if (!name) return;
  const prefix = name + '=';
  return req.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(prefix))?.slice(prefix.length);
}

function nativeExternalRoutes(service: NativeExternalIdentityService, reporter: ErrorReporter) {
  const stateName = 'ai_idaas_state';
  const responsePath = idaasPath + '/complete';
  const callbackPath = idaasPath + '/callback';
  const clearState = cookie(stateName, '', callbackPath, 0, 'Lax');
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const path = url.pathname;
    if (service.mode === 'organization' && req.method === 'GET' && path === organizationPath) {
      const navigating = url.searchParams.get('continue') === '1';
      if (!navigating && req.headers['sec-fetch-site'] === 'cross-site') throw unauthorized();
      const providerCookie = rawCookie(req, service.organizationCookie);
      const platformSession = readSessionCookie(req, sessionName);
      let login: AccountLogin | undefined;
      if (platformSession) {
        try { login = await service.restore(platformSession); }
        catch (error) {
          if (!(error instanceof ApplicationError) || error.definition.category !== 'unauthenticated') throw error;
        }
      }
      if (!login && providerCookie) {
        try { login = await service.identifyOrganization(providerCookie); }
        catch (error) {
          if (!navigating || !(error instanceof ApplicationError) || error.definition.category !== 'unauthenticated') throw error;
        }
      }
      const destination = safeLoginReturnPath(url.searchParams.get('returnTo') ?? undefined);
      if (login) {
        putSession(res, login);
        if (navigating) redirect(res, 303, destination);
        else json(res, 200, { state: login.state });
      } else if (navigating) redirect(res, 302, service.organizationLogin(destination));
      else throw unauthorized();
      return true;
    }
    if (service.mode !== 'idaas_oauth') return false;
    if (req.method === 'GET' && path === idaasPath + '/authorize') {
      const pending = await service.beginIdaas(url.searchParams.get('returnTo') ?? undefined);
      res.setHeader('Set-Cookie', cookie(stateName, pending.binding, callbackPath, 300, 'Lax'));
      redirect(res, 302, pending.url);
      return true;
    }
    if (req.method === 'GET' && path === callbackPath) {
      res.setHeader('Set-Cookie', [clearState, cookie(completionName, '', responsePath, 0, 'Lax')]);
      try {
        const params = url.searchParams;
        const result = await service.callbackIdaas({ state: params.get('state') ?? undefined, code: params.get('code') ?? undefined,
          binding: readSessionCookie(req, stateName), denied: params.has('error') });
        res.setHeader('Set-Cookie', [clearState, cookie(completionName, result.completion, responsePath, 60, 'Lax')]);
        redirect(res, 303, '/login?' + new URLSearchParams({ idaas: 'complete', returnTo: result.returnTo }));
      } catch (cause) {
        const { response } = reporter.capture(cause, { requestId, module: 'project-auth' });
        const reason = response.code === 'EXTERNAL_LOGIN_STATE_INVALID' ? 'invalid_state'
          : response.code === 'INVALID_CALLBACK' ? 'invalid_callback'
            : response.code === 'AUTHORIZATION_DENIED' ? 'authorization_denied' : 'login_failed';
        redirect(res, 303, '/login?' + new URLSearchParams({ idaasError: reason, errorCode: response.code, errorId: response.error_id, requestId: response.request_id }));
      }
      return true;
    }
    if (req.method === 'POST' && path === responsePath) {
      requireSameOrigin(req, service.origin);
      const login = await service.completeIdaas(readSessionCookie(req, completionName));
      putSession(res, login, { extraCookies: [cookie(completionName, '', responsePath, 0, 'Lax')] });
      json(res, 200, { state: login.state });
      return true;
    }
    return false;
  };
}

export function createAccountsController(
  accounts: AccountSessionService | undefined, maxBytes: number, configuredOrigin?: string, external?: AccountsExternalFixture,
  native?: { service: NativeExternalIdentityService; reporter: ErrorReporter },
) {
  const fixture = accounts && configuredOrigin && external ? createExternalController(external, configuredOrigin, maxBytes) : undefined;
  const nativeRoutes = native && nativeExternalRoutes(native.service, native.reporter);
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId = '') => {
    const method = req.method;
    const path = url.pathname;
    if (method === 'GET' && path === '/v1/auth/login-mode') {
      const mode = native?.service.mode ?? (fixture && external ? external.mode : accounts ? 'standalone' : 'project');
      json(res, 200, { mode });
      return true;
    }
    if (path === '/v1/auth/session' && (method === 'GET' || method === 'POST')) {
      const service = native?.service ?? accounts;
      if (!service || readSessionCookie(req, 'obs_session')) {
        noContent(res);
        return true;
      }
      const renew = method === 'POST';
      if (renew) requireSameOrigin(req, native?.service.origin ?? configuredOrigin ?? directPlatformOrigin(req));
      const remainingMs = await service.sessionRemainingMs(session(req), renew);
      json(res, 200, { remainingMs, idleSeconds: service.sessionPolicy.idleSeconds });
      return true;
    }
    if (nativeRoutes && await nativeRoutes(req, res, url, requestId)) return true;
    if (!accounts || (!path.startsWith('/v1/auth/') && !path.startsWith(adminPath))) return false;
    const origin = configuredOrigin ?? directPlatformOrigin(req);
    const localSessionOptions = { secure: origin.startsWith('https:') };
    if (fixture && await fixture(req, res, url)) return true;
    if (!fixture && method === 'POST' && path === '/v1/auth/apikey') {
      requireSameOrigin(req, origin);
      const input = object(await readJsonBody(req, maxBytes, 'ACCOUNT'));
      try {
        const login = await accounts.login(text(input.username), text(input.password));
        putSession(res, login, localSessionOptions);
        json(res, 200, { state: login.state });
      } catch (cause) {
        if (cause instanceof ApplicationError && cause.definition.code === 'AUTH_RATE_LIMITED') res.setHeader('Retry-After', '60');
        throw cause;
      }
      return true;
    }
    if (method === 'GET' && path === passwordPath) {
      json(res, 200, { mode: await accounts.passwordMode(session(req, true)) });
      return true;
    }
    if (method === 'POST' && path === passwordPath) {
      requireSameOrigin(req, origin);
      const credential = session(req, true);
      const input = object(await readJsonBody(req, maxBytes, 'ACCOUNT'));
      const login = await accounts.changePassword(credential, text(input.newPassword),
        input.currentPassword === undefined ? undefined : text(input.currentPassword));
      putSession(res, login, localSessionOptions);
      noContent(res);
      return true;
    }
    if (method === 'GET' && path === adminPath) {
      json(res, 200, await accounts.listAccounts(session(req)));
      return true;
    }
    if (method === 'POST' && (path === adminPath || path === adminPath + '/batch')) {
      requireSameOrigin(req, origin);
      const credential = session(req);
      const input = object(await readJsonBody(req, maxBytes, 'ACCOUNT'));
      if (path.endsWith('/batch')) {
        if (!Array.isArray(input.usernames) || input.usernames.length < 1 || input.usernames.length > 200) invalid();
        json(res, 200, await accounts.importAccounts(credential, input.usernames.map(text)));
      } else {
        json(res, 201, await accounts.createAccount(credential, {
          username: text(input.username), password: input.password === undefined ? undefined : text(input.password),
        }));
      }
      return true;
    }
    const target = /^\/v1\/access\/admin\/accounts\/([^/]+)(\/reset-password)?$/.exec(path);
    if (!target || (target[2] ? method !== 'POST' : method !== 'DELETE')) return false;
    requireSameOrigin(req, origin);
    const credential = session(req);
    let username: string;
    try { username = decodeURIComponent(target[1]); } catch { return invalid(); }
    if (target[2]) {
      const input = object(await readJsonBody(req, maxBytes, 'ACCOUNT'));
      await accounts.resetPassword(credential, username, text(input.password));
    } else await accounts.disableAccount(credential, username);
    noContent(res);
    return true;
  };
}
