import { createHash } from 'node:crypto';
import { after } from 'node:test';
import { startIsolatedControlCore } from './isolated-control-core';
import { createWebAccount, readWebAccount } from '@/lib/storage-core/web-accounts';
import { NextRequest } from 'next/server';

const issuedKeys = new Map<string,string>();
let fixture:ReturnType<typeof startIsolatedControlCore>|undefined;
after(async()=>{if(fixture)await (await fixture).dispose();});

export function testApiKey(username: string): string {
  const issued=issuedKeys.get(username);
  if(issued)return issued;
  const digest = createHash('sha256').update(username).digest('hex').slice(0, 32);
  return `wi_test_${digest}`;
}

export async function ensureTestApiUsers(...usernames: string[]): Promise<void> {
  fixture ??= startIsolatedControlCore(['admin']);
  await fixture;
  for(const username of new Set(usernames.filter(Boolean))){
    const account=await readWebAccount(username) ?? await createWebAccount(username==='admin'?'bootstrap':'organization',username);
    issuedKeys.set(username,account.apiKey);
  }
}

export function testRequest(url: string, username: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('x-witty-api-key', testApiKey(username));
  return new Request(url, { ...init, headers });
}

export function testNextRequest(url: string, username: string, init: RequestInit = {}): NextRequest {
  const headers = new Headers(init.headers);
  headers.set('x-witty-api-key', testApiKey(username));
  return new NextRequest(
    url,
    { ...init, headers } as ConstructorParameters<typeof NextRequest>[1],
  );
}
