import test from 'node:test';
import assert from 'node:assert/strict';
import {startIsolatedControlCore} from './helpers/isolated-control-core';
import {createWebAccount} from '@/lib/storage-core/web-accounts';
import {hashCorePassword} from '@/lib/auth/password';
import {POST as login} from '@/app/api/auth/apikey/route';
import {POST as password} from '@/app/api/auth/password/route';
import {GET as session} from '@/app/api/auth/session/route';
import {GET as versions, POST as publish} from '@/app/api/evaluation-assets/route';
import {POST as createAccount} from '@/app/api/admin/accounts/route';
import {DELETE as disable} from '@/app/api/admin/accounts/[username]/route';

function req(url:string,body?:unknown,headers:Record<string,string>={}) {
  return new Request('http://localhost'+url,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
}

test('standalone account activation, version publication, lookup and disabling use Core HTTP',async t=>{
  const fixture=await startIsolatedControlCore(['admin']);
  t.after(()=>fixture.dispose());
  const admin=await createWebAccount('bootstrap','admin',await hashCorePassword('bootstrap-password-01'));
  const adminHeaders={'x-witty-api-key':admin.apiKey};
  const account=await createAccount(req('/api/admin/accounts',{username:'tester',password:'temporary-password-01'},adminHeaders));
  assert.equal(account.status,201);
  const initial=await login(req('/api/auth/apikey',{username:'tester',password:'temporary-password-01'}));
  assert.equal(initial.status,200);
  const pending=await initial.json();
  assert.equal(pending.passwordChangeRequired,true);
  assert.equal(pending.apiKey,undefined);
  const setup={'x-witty-password-token':pending.passwordSetupToken};
  const changed=await password(req('/api/auth/password',{newPassword:'changed-password-02'},setup));
  assert.equal(changed.status,200);
  assert.equal((await session(req('/api/auth/session',undefined,setup))).status,401);
  const signedIn=await login(req('/api/auth/apikey',{username:'tester',password:'changed-password-02'}));
  const identity=await signedIn.json();assert.equal(identity.passwordChangeRequired,false);
  const headers={'x-witty-api-key':identity.apiKey};
  const response=await publish(req('/api/evaluation-assets',{action:'agent-publish',platform:'opencode',agentName:'build',note:'first version',requestId:'publication-1'},headers));
  assert.equal(response.status,200);
  const first=await response.json();assert.equal(first.created,true);
  const view=await versions(req('/api/evaluation-assets?'+new URLSearchParams({kind:'agent',businessId:first.head.businessId,versionId:first.version.id}),undefined,headers));
  assert.equal(view.status,200);
  assert.equal((await view.json()).selectedVersion.content.changeDescription,'first version');
  assert.equal((await disable(req('/api/admin/accounts/tester',undefined,adminHeaders),{params:Promise.resolve({username:'tester'})})).status,200);
  assert.equal((await session(req('/api/auth/session',undefined,headers))).status,401);
});
