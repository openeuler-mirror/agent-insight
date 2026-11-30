import { createHash, createPublicKey, verify } from 'node:crypto';
import { ApplicationError } from '../../../foundation/common/errors/runtime';

type Data = Record<string, unknown>;
const object = (value: unknown): Data | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : undefined;
export const identityHash = (value: string) => createHash('sha256').update(value).digest('base64url');
export const externalUnauthorized = () => new ApplicationError({ code: 'AUTH_REQUIRED', category: 'unauthenticated',
  safeMessage: 'An external sign-in is required.', retryable: false });
export const externalStateInvalid = () => new ApplicationError({ code: 'EXTERNAL_LOGIN_STATE_INVALID', category: 'unauthenticated',
  safeMessage: 'The sign-in attempt is invalid or expired.', retryable: false });
const invalidResponse = () => new ApplicationError({ code: 'IDAAS_LOGIN_FAILED', category: 'unauthenticated',
  safeMessage: 'The identity provider could not verify this sign-in.', retryable: false });
const unavailable = () => new ApplicationError({ code: 'EXTERNAL_IDENTITY_UNAVAILABLE', category: 'upstream-failure',
  safeMessage: 'The external identity provider is unavailable.', retryable: true });
const forbidden = () => new ApplicationError({ code: 'AUTHORIZATION_DENIED', category: 'forbidden',
  safeMessage: 'This account does not meet the configured sign-in policy.', retryable: false });

export type OrganizationIdentity = {
  mode: 'organization'; namespace: string; cookieName: string;
  loginUrl(redirectUri: string): string;
  identify(cookie: string): Promise<string>;
};
export type OidcIdentity = {
  mode: 'idaas_oauth'; namespace: string;
  authorize(input: { state: string; verifier: string; nonce: string; redirectUri: string }): string;
  exchange(input: { code: string; verifier: string; nonce: string; redirectUri: string }): Promise<string>;
};
export type ExternalIdentityProvider = OrganizationIdentity | OidcIdentity;

export function secureEndpoint(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Configure an HTTPS identity endpoint.');
  return url;
}

async function fetchJson(transport: typeof fetch, url: URL, init: RequestInit = {}): Promise<Data> {
  let response: Response;
  try { response = await transport(url, { ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) }); }
  catch { throw unavailable(); }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 400 || response.status === 401 || response.status === 403) throw invalidResponse();
    throw unavailable();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512 * 1024) throw invalidResponse();
      chunks.push(value);
    }
    const data = object(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))));
    if (!data) throw invalidResponse();
    return data;
  } catch { throw invalidResponse(); }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function subject(value: unknown) {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof id !== 'string' || !id.trim() || id.length > 256 || /[\x00-\x1f\x7f]/.test(id)) throw invalidResponse();
  return id;
}

export function createOrganizationIdentity(input: {
  loginUrl: string; userInfoUrl: string; cookieName: string; returnParameter?: string;
}, transport = fetch): OrganizationIdentity {
  const login = secureEndpoint(input.loginUrl);
  const info = secureEndpoint(input.userInfoUrl);
  const returnParameter = input.returnParameter ?? 'returnTo';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.cookieName) || /^(ai_|obs_session$)/i.test(input.cookieName) ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(returnParameter)) throw new Error('Invalid organization identity configuration.');
  return {
    mode: 'organization', namespace: identityHash('organization:' + info.origin),
    cookieName: input.cookieName,
    loginUrl(redirectUri) {
      const url = new URL(login);
      url.searchParams.set(returnParameter, redirectUri);
      return url.href;
    },
    async identify(cookie) {
      if (!cookie || !/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}$/.test(cookie)) throw externalUnauthorized();
      const result = await fetchJson(transport, info, { headers: { Accept: 'application/json',
        Cookie: input.cookieName + '=' + cookie } });
      const data = object(result.data) ?? result;
      return subject(data.id ?? data.sub);
    },
  };
}

function jwtPart(value: string): Data {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw invalidResponse();
  try {
    const decoded = Buffer.from(value, 'base64url');
    const result = object(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(decoded)));
    if (result && decoded.toString('base64url') === value) return result;
  } catch {}
  throw invalidResponse();
}

export function createOidcIdentity(input: {
  issuer: string; authorizeUrl: string; tokenUrl: string; jwksUrl: string; clientId: string; clientSecret: string;
  scope?: string; allowedGroups?: readonly string[];
}, transport = fetch, now = Date.now): OidcIdentity {
  const issuer = secureEndpoint(input.issuer);
  if (issuer.search || !input.clientId || !input.clientSecret) throw new Error('Invalid OpenID Connect configuration.');
  const authorize = secureEndpoint(input.authorizeUrl);
  const token = secureEndpoint(input.tokenUrl);
  const keys = secureEndpoint(input.jwksUrl);
  const scopes = Array.from(new Set(['openid', ...(input.scope?.trim().split(/\s+/).filter(Boolean) ?? [])])).join(' ');
  let cache: { until: number; digest: Data[] } | undefined;
  async function readKeys(refresh = false) {
    if (!refresh && cache && cache.until > now()) return cache.digest;
    const result = await fetchJson(transport, keys, { headers: { Accept: 'application/json' } });
    if (!Array.isArray(result.keys) || result.keys.length > 64) throw invalidResponse();
    const digest = result.keys.map(object).filter((key): key is Data => key !== undefined);
    cache = { until: now() + 3 * 60_000, digest };
    return digest;
  }

  function signatureValid(list: Data[], keyId: string, signed: Buffer, signature: Buffer) {
    const jwk = list.find(key => key.kid === keyId && key.kty === 'RSA' && (!key.use || key.use === 'sig') &&
      (!key.alg || key.alg === 'RS256') && (!key.key_ops || Array.isArray(key.key_ops) && key.key_ops.includes('verify')));
    if (!jwk || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return false;
    try {
      const publicKey = createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
      return Number(publicKey.asymmetricKeyDetails?.modulusLength) >= 2048 && verify('RSA-SHA256', signed, publicKey, signature);
    } catch { return false; }
  }

  return {
    mode: 'idaas_oauth', namespace: identityHash('oidc:' + input.issuer + ':' + input.clientId),
    authorize({ state, verifier, nonce, redirectUri }) {
      const url = new URL(authorize);
      for (const [key, value] of Object.entries({ client_id: input.clientId, response_type: 'code', redirect_uri: redirectUri,
        scope: scopes, state, nonce, code_challenge: identityHash(verifier), code_challenge_method: 'S256' })) url.searchParams.set(key, value);
      return url.href;
    },
    async exchange({ code, verifier, nonce, redirectUri }) {
      const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: input.clientId, client_secret: input.clientSecret,
        redirect_uri: redirectUri, code_verifier: verifier, code });
      const received = await fetchJson(transport, token, { method: 'POST', headers: { Accept: 'application/json' }, body });
      const idToken = received.id_token;
      if (typeof idToken !== 'string' || idToken.length > 16_384) throw invalidResponse();
      const [headerText, bodyText, signatureText, extra] = idToken.split('.');
      if (!headerText || !bodyText || !signatureText || extra !== undefined || !/^[A-Za-z0-9_-]+$/.test(signatureText)) throw invalidResponse();
      const header = jwtPart(headerText);
      const claims = jwtPart(bodyText);
      if (header.alg !== 'RS256' || header.crit !== undefined || typeof header.kid !== 'string' || header.kid.length > 128) throw invalidResponse();
      const signature = Buffer.from(signatureText, 'base64url');
      const signed = Buffer.from(headerText + '.' + bodyText);
      const cached = await readKeys();
      if (!signatureValid(cached, header.kid, signed, signature) && !signatureValid(await readKeys(true), header.kid, signed, signature)) {
        throw invalidResponse();
      }
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      const current = Math.floor(now() / 1000);
      if (claims.iss !== input.issuer || !aud.includes(input.clientId) || aud.some(item => typeof item !== 'string') ||
        (aud.length > 1 || claims.azp !== undefined) && claims.azp !== input.clientId || claims.nonce !== nonce ||
        typeof claims.exp !== 'number' || !Number.isSafeInteger(claims.exp) || claims.exp <= current ||
        typeof claims.iat !== 'number' || !Number.isSafeInteger(claims.iat) || claims.iat > current + 60 || claims.iat < current - 600 ||
        claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > current + 60)) throw invalidResponse();
      if (input.allowedGroups?.length && (!Array.isArray(claims.groups) ||
        !input.allowedGroups.some(group => (claims.groups as unknown[]).includes(group)))) throw forbidden();
      return subject(claims.sub);
    },
  };
}
