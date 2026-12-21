import { randomBytes, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import { ApplicationError } from '../../../foundation/common/errors/runtime';
import { registerTransactions } from '../../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import { safeLoginReturnPath } from '../../validation/login-return';
import type { NativeExternalIdentityService } from '../../interfaces/external-login-service';
import { defaultAccountSessionPolicy } from '../../interfaces/account-session-service';
import type { AccountLogin } from '../../interfaces/account-session-service';
import type { ExternalIdentitySettings } from '../../interfaces/internal/external-identity-provider';
import { externalStateInvalid, externalUnauthorized, identityHash, secureEndpoint } from './external-identity-providers';

type TokenKind = 'state' | 'completion' | 'session';
type Scope = { projectId: string; provider: string };
type Token = Scope & { digest: string; kind: TokenKind };
type Stored = { payload: string };
const where = 'project_id=$1 AND provider=$2 AND token_digest=$3 AND kind=$4';
const scopeParams = (input: Scope) => [input.projectId, input.provider];
const tokenParams = (input: Token) => [...scopeParams(input), input.digest, input.kind];
const readToken = statement<'read', Token, Stored>('read', 'access.external-session.lookup',
  'SELECT payload FROM platform_external_identity_tokens WHERE ' + where + ' AND expires_at>clock_timestamp()', tokenParams);
const readLifetime = statement<'read', Token, { expires_at: Date; checked_at: Date }>('read', 'access.external-session.lifetime',
  'SELECT expires_at,clock_timestamp() AS checked_at FROM platform_external_identity_tokens WHERE ' + where +
    ' AND expires_at>clock_timestamp()', tokenParams);
const renewSession = statement<'write', Token & { idle: number }, never>('write', 'access.external-session.renew',
  "UPDATE platform_external_identity_tokens SET expires_at=LEAST(absolute_expires_at,clock_timestamp()+($5::integer*interval '1 second'))" +
    ' WHERE ' + where + ' AND absolute_expires_at IS NOT NULL AND expires_at>clock_timestamp()',
  input => [...tokenParams(input), input.idle]);
const useToken = statement<'write', Token & { binding?: string }, Stored>('write', 'access.external-session.consume',
  'DELETE FROM platform_external_identity_tokens WHERE ' + where +
    ' AND expires_at>clock_timestamp() AND binding_digest IS NOT DISTINCT FROM $5 RETURNING payload',
  input => [...tokenParams(input), input.binding ?? null]);
const putToken = statement<'write', Token & { payload: string; ttl: number; max?: number; binding?: string }, never>('write', 'access.external-session.store',
  "INSERT INTO platform_external_identity_tokens(project_id,provider,token_digest,kind,payload,expires_at,binding_digest,absolute_expires_at) " +
    "VALUES ($1,$2,$3,$4,$5,clock_timestamp()+($6::integer*interval '1 second'),$7,clock_timestamp()+($8::integer*interval '1 second'))",
  input => [...tokenParams(input), input.payload, input.ttl, input.binding ?? null, input.max ?? input.ttl]);
const pruneTokens = statement<'write', Scope, never>('write', 'access.external-session.prune',
  'DELETE FROM platform_external_identity_tokens WHERE project_id=$1 AND provider=$2 AND expires_at<=clock_timestamp()', scopeParams);

const random = () => randomBytes(32).toString('base64url');
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const externalAccountSessionPrefix = 'account-external.';
const idaasCallbackPath = '/v1/auth/idaas-oauth/callback';

type State = { returnTo: string; verifier: string; nonce: string };
type Identity = { principalId: string };

export function createPostgresExternalIdentity(runner: TransactionRunner<WorkspaceContext>, input: ExternalIdentitySettings): NativeExternalIdentityService {
  const operations = registerTransactions(runner, 'workspace', 'project-auth.external-identity');
  const sessionPolicy = input.sessionPolicy ?? defaultAccountSessionPolicy;
  async function lifetime(db: ReadSession, token: Token) {
    const [row] = await db.query(readLifetime, token);
    if (!row) throw externalUnauthorized();
    return row.expires_at.getTime() - row.checked_at.getTime();
  }
  const runLifetime = operations.snapshot('session-lifetime', (db, _context, token: Token) => lifetime(db, token));
  const runRenew = operations.transaction('renew-session', async (db, _context, token: Token) => {
    await db.execute(renewSession, { ...token, idle: sessionPolicy.idleSeconds });
    return lifetime(db, token);
  });
  const runAuthenticate = operations.snapshot('authenticate', (db, _context, session: string) => db.query(readToken, key(session, 'session')));
  const runIdentifyOrganization = operations.transaction('identify-organization', async (db, _context, member: Identity) => {
    await db.execute(pruneTokens, scope);
    return issue(db, member);
  });
  const runBeginIdaas = operations.transaction('begin-idaas', async (db, _context, state: string, payload: State, binding: string) => {
    await db.execute(pruneTokens, scope);
    await db.execute(putToken, { ...key(state, 'state'), ttl: 300, payload: JSON.stringify(payload), binding: identityHash(binding) });
  });
  const runConsumeIdaasState = operations.transaction('consume-idaas-state', (db, _context, token: Token & { binding: string }) => db.execute(useToken, token));
  const runStoreIdaasCompletion = operations.transaction('store-idaas-completion', (db, _context, completion: string, subject: string) => db.execute(putToken, {
    ...key(completion, 'completion'), ttl: 60, payload: JSON.stringify(identity(subject)),
  }));
  const runCompleteIdaas = operations.transaction('complete-idaas', async (db, _context, completion: string) => {
    const [row] = (await db.execute(useToken, key(completion, 'completion'))).rows;
    if (!row) throw externalStateInvalid();
    return issue(db, JSON.parse(row.payload) as Identity);
  });

  const { projectId, provider } = input;
  const endpoint = secureEndpoint(input.origin);
  if (endpoint.pathname !== '/' || endpoint.search) throw new Error('Configure the HTTPS platform origin.');
  const origin = endpoint.origin;
  const operationContext = (): WorkspaceContext => ({ projectId, workspaceId: projectId, principalId: 'external-identity', requestId: randomUUID() });
  const scope = { projectId, provider: provider.namespace };
  const redirectUri = origin + idaasCallbackPath;
  const key = (raw: string, kind: TokenKind): Token => ({ ...scope, digest: identityHash(raw), kind });
  const identity = (subject: string): Identity => ({ principalId: 'external:' + provider.namespace.slice(0, 22) + ':' + identityHash(subject) });

  async function issue(db: WriteSession, member: Identity): Promise<AccountLogin> {
    const session = externalAccountSessionPrefix + random();
    await db.execute(putToken, { ...key(session, 'session'), payload: JSON.stringify(member), ttl: sessionPolicy.idleSeconds, max: sessionPolicy.maxSeconds });
    return { state: 'authenticated', session, maxAgeSeconds: sessionPolicy.maxSeconds };
  }

  async function authenticate(session: string, targetProject: string) {
    const raw = session.startsWith(externalAccountSessionPrefix) ? session.slice(externalAccountSessionPrefix.length) : '';
    if (!tokenPattern.test(raw)) throw externalUnauthorized();
    const [row] = await runAuthenticate(operationContext(), session);
    if (!row) throw externalUnauthorized();
    if (targetProject !== projectId) throw new ApplicationError({ code: 'PROJECT_FORBIDDEN', category: 'forbidden',
      safeMessage: 'Project access is forbidden.', retryable: false });
    return { ...(JSON.parse(row.payload) as Identity), projectId, workspaceId: projectId };
  }

  return {
    sessionPolicy,
    sessionRemainingMs(session, renew) {
      return (renew ? runRenew : runLifetime)(operationContext(), key(session, 'session'));
    },
    mode: provider.mode,
    origin,
    authenticate,
    async restore(session: string): Promise<AccountLogin> {
      await authenticate(session, projectId);
      return { state: 'authenticated', session, maxAgeSeconds: sessionPolicy.maxSeconds };
    },
    organizationCookie: provider.mode === 'organization' ? provider.cookieName : undefined,
    organizationLogin(returnTo?: string) {
      if (provider.mode !== 'organization') throw externalUnauthorized();
      const callback = new URL('/v1/auth/organization', origin);
      callback.searchParams.set('continue', '1');
      callback.searchParams.set('returnTo', safeLoginReturnPath(returnTo));
      return provider.loginUrl(callback.href);
    },
    async identifyOrganization(cookie: string): Promise<AccountLogin> {
      if (provider.mode !== 'organization') throw externalUnauthorized();
      const member = identity(await provider.identify(cookie));
      return runIdentifyOrganization(operationContext(), member);
    },
    async beginIdaas(returnTo?: string) {
      if (provider.mode !== 'idaas_oauth') throw externalUnauthorized();
      const state = random();
      const binding = random();
      const payload: State = { returnTo: safeLoginReturnPath(returnTo), nonce: random(), verifier: random() };
      await runBeginIdaas(operationContext(), state, payload, binding);
      return { binding, url: provider.authorize({ ...payload, state, redirectUri }) };
    },
    async callbackIdaas(input: { state?: string; binding?: string; code?: string; denied: boolean }) {
      if (provider.mode !== 'idaas_oauth' || !input.state || !input.binding ||
          !tokenPattern.test(input.state) || !tokenPattern.test(input.binding)) throw externalStateInvalid();
      const token = { ...key(input.state, 'state'), binding: identityHash(input.binding) };
      const [row] = (await runConsumeIdaasState(operationContext(), token)).rows;
      if (!row) throw externalStateInvalid();
      if (input.denied) throw new ApplicationError({ code: 'AUTHORIZATION_DENIED', category: 'forbidden',
        safeMessage: 'The authorization request was denied.', retryable: false });
      if (!input.code || !/^[\x21-\x7e]{1,2048}$/.test(input.code)) {
        throw new ApplicationError({ code: 'INVALID_CALLBACK', category: 'unauthenticated',
          safeMessage: 'The authorization callback is invalid.', retryable: false });
      }
      const payload = JSON.parse(row.payload) as State;
      const subject = await provider.exchange({ code: input.code, redirectUri, ...payload });
      const completion = random();
      await runStoreIdaasCompletion(operationContext(), completion, subject);
      return { completion, returnTo: payload.returnTo };
    },
    async completeIdaas(completion?: string) {
      if (provider.mode !== 'idaas_oauth' || !completion || !tokenPattern.test(completion)) throw externalStateInvalid();
      return runCompleteIdaas(operationContext(), completion);
    },
  };
}
