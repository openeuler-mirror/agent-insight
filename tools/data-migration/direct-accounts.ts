import { randomBytes, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import type { TransactionRunner } from '../../packages/core/foundation/storage/interfaces/transactional/session';
import { registerTransactions } from '../../packages/core/foundation/storage/runtime/operation-host';
import { defineStatement } from '../../packages/core/foundation/storage/runtime/statements';

type Key = { project: string; username: string };
type Account = { username: string; principal_id: string; is_admin: boolean; disabled: boolean };
const list = defineStatement<'read', string, Account>('read', 'witty.project-accounts',
  'SELECT username,principal_id,is_admin,disabled FROM platform_local_accounts WHERE project_id=$1',
  project => [project]);
const read = defineStatement<'read', Key, Account>('read','witty.direct-read-account',
  'SELECT username,principal_id,is_admin,disabled FROM platform_local_accounts WHERE project_id=$1 AND username=$2',
  k => [k.project,k.username]);
const insert = defineStatement<'write', Key & {principal: string; stamp: string; disabled: boolean}, never>(
  'write','witty.direct-create-account',
  'INSERT INTO platform_local_accounts(project_id,username,principal_id,password_salt,password_hash,is_admin,needs_password_setup,disabled,created_at) ' +
  'VALUES ($1,$2,$3,$4,$5,FALSE,TRUE,$6,$7) ON CONFLICT DO NOTHING',
  k => [k.project,k.username,k.principal,randomBytes(16),randomBytes(32),k.disabled,k.stamp], { utcParams: [7] });


export async function directAccounts(runner: TransactionRunner<WorkspaceContext>, projectId: string) {
  const ctx = { projectId, workspaceId: projectId, principalId: 'witty-migration', requestId: randomUUID() };
  const accounts = await runner.read(ctx, db => db.query(list, projectId));
  const byName = new Map(accounts.map(a => [a.username, a]));
  const byPrincipal = new Map(accounts.map(a => [a.principal_id, a]));
  const admins = accounts.filter(a => a.is_admin && !a.disabled);
  const initialized = accounts.some(a => a.is_admin);
  const create = registerTransactions(runner,'workspace','witty.direct-accounts').transaction('create',
    async (db, scope, key: Key, principal: string, disabled: boolean) => {
      const result = await db.execute(insert, { ...key, principal, disabled, stamp: new Date().toISOString() });
      const [account] = await db.query(read, key);
      return { account, created: result.affectedRows === 1 };
    });
  return {
    administrator: admins.length === 1 ? admins[0] : undefined,
    find(username: string, principal: string) { return byName.get(username) ?? byPrincipal.get(principal); },
    async resolve(username: string, principal: string, disabled: boolean) {
      const existing = this.find(username, principal);
      if (existing) return { state: 'reused', principal: existing.principal_id };
      if (!initialized) {
        // A future first login may claim any username as administrator. Do not occupy that login.
        if (disabled) return { state: 'deferred', reason: 'disabled-account-cannot-reserve-login' };
        return { state: 'identity-only', principal };
      }
      const { account, created } = await create(ctx, { project: projectId, username }, principal, disabled);
      if (!account) return { state: 'deferred', reason: 'account-ownership-conflict' };
      byName.set(account.username, account);
      byPrincipal.set(account.principal_id, account);
      return { state: created ? 'created' : 'reused', principal: account.principal_id };
    },
  };
}
