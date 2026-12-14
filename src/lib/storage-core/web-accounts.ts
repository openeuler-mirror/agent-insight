import { compatibilityContext } from './compat';
import { controllerHeaders } from './controller';
import { requestCore } from './server';

export interface WebAccount {
  username: string;
  principal: string;
  apiKey: string;
  externalAccount: string | null;
  passwordHash: string | null;
  passwordUpdatedAt: string | null;
  mustChangePassword: boolean;
  disabledAt: string | null;
}

type Authority = 'login' | 'admin' | 'bootstrap' | 'password-setup' | 'organization';
type Operation = 'read' | 'list' | 'create' | 'password' | 'rehash' | 'disable';

async function call<T>(authority: Authority, action: Operation, fields: Record<string, unknown>, request?: Request): Promise<T> {
  let token: string | undefined;
  if (authority === 'admin') {
    if (!request) throw new Error('Account administration requires a request');
    const presented = request.headers.get('x-witty-api-key') || new URL(request.url).searchParams.get('apiKey') || '';
    const actor = await compatibilityContext(new Request(request.url, {headers: {'x-witty-api-key': presented}}));
    fields = {...fields, admin: actor.username};
    token = actor.token;
  }
  const body = JSON.stringify({...fields, authority, action});
  const headers = await controllerHeaders({principal: 'web-accounts', workspace: 'web-accounts'}, body, 'web-accounts/v1');
  const {data} = await requestCore('/v1/compat/web-accounts', {method: 'POST', body, token, headers}, fetch);
  if (!Object.hasOwn(data, 'value')) throw new Error('Invalid Web account response');
  return data.value as T;
}

export const readWebAccount = (username: string) => call<WebAccount | null>('login', 'read', {username});
export const listWebAccounts = (request: Request) => call<Array<Omit<WebAccount, 'passwordHash' | 'apiKey'> & {hasPassword: boolean}>>('admin', 'list', {}, request);
export const disableWebAccount = (request: Request, username: string) => call<WebAccount>('admin', 'disable', {username}, request);
export const createWebAccount = (authority: 'bootstrap' | 'organization' | 'admin', username: string, passwordHash?: string, request?: Request) =>
  call<WebAccount>(authority, 'create', {username, passwordHash, mustChangePassword: !!passwordHash}, request);
export const writeWebPassword = (authority: 'bootstrap' | 'password-setup' | 'admin', account: WebAccount, passwordHash: string, mustChangePassword: boolean, request?: Request, setupToken = false) =>
  call<WebAccount>(authority, 'password', {username: account.username, expectedVersion: account.passwordUpdatedAt, passwordHash, mustChangePassword, setupToken}, request);
export const rehashWebPassword = (account: WebAccount, passwordHash: string) =>
  call<WebAccount>('login', 'rehash', {username: account.username, expectedVersion: account.passwordUpdatedAt, passwordHash});
