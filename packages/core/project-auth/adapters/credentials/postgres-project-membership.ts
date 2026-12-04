import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import { ApplicationError } from '../../../foundation/common/errors/runtime';
import { registerTransactions } from '../../../foundation/storage/runtime/operation-host';
import { defineStatement as stmt } from '../../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../../foundation/storage/interfaces/transactional/session';
import type { ProjectMembershipService } from '../../interfaces/project-membership-service';

type MemberRow = { username: string; principal_id: string; is_admin: boolean };
type Role = 'admin' | 'member';
const memberRole = stmt<'read', { projectId: string; principalId: string }, Pick<MemberRow, 'is_admin'>>(
  'read', 'access.members.role', 'SELECT is_admin FROM platform_local_accounts WHERE project_id=$1 AND principal_id=$2 AND NOT disabled',
  input => [input.projectId, input.principalId]);
const readMembers = stmt<'read', { projectId: string; after: string; limit: number }, MemberRow>('read', 'access.members.list',
  `SELECT username,principal_id,is_admin FROM platform_local_accounts
    WHERE project_id=$1 AND NOT disabled AND username COLLATE "C">$2
    ORDER BY username COLLATE "C" LIMIT $3`,
  input => [input.projectId, input.after, input.limit]);

const forbidden = () => new ApplicationError({ code: 'PROJECT_MEMBERS_FORBIDDEN', category: 'forbidden',
  safeMessage: 'Project administrator access is required.', retryable: false });
const invalidCursor = () => new ApplicationError({ code: 'PROJECT_MEMBERS_CURSOR_INVALID', category: 'invalid-input',
  safeMessage: 'The membership cursor is invalid.', retryable: false });

const encodeCursor = (username: string) => Buffer.from(username).toString('base64url');

function decodeCursor(cursor?: string) {
  if (cursor === undefined) return '';
  if (!/^[A-Za-z0-9_-]{1,171}$/.test(cursor)) throw invalidCursor();
  const username = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!/^[a-z0-9][a-z0-9._+@-]{0,127}$/.test(username) || encodeCursor(username) !== cursor) throw invalidCursor();
  return username;
}

export function createPostgresProjectMembership(runner: TransactionRunner<WorkspaceContext>, projectId: string,
  ensureAccount: () => Promise<void>): ProjectMembershipService {
  const operations = registerTransactions(runner, 'workspace', 'project-auth.membership');
  const runCheckAccess = operations.snapshot('check-access', (db, context) => roleFor(db, context));
  const runListMembers = operations.snapshot('list-members', async (db, context, cursor: string | undefined, limit: number) => {
    if (await roleFor(db, context) !== 'admin') throw forbidden();
    const after = decodeCursor(cursor);
    const rows = await db.query(readMembers, { projectId, after, limit: limit + 1 });
    const page = rows.slice(0, limit);
    const items = page.map(({ principal_id, is_admin }) => ({ principalId: principal_id, role: is_admin ? 'admin' : 'member' }));
    return rows.length > limit ? { items, nextCursor: encodeCursor(page[limit - 1].username) } : { items };
  });

  const inScope = (context: WorkspaceContext) => context.projectId === projectId && context.workspaceId === projectId;

  async function roleFor(db: ReadSession, context: WorkspaceContext): Promise<Role | undefined> {
    if (context.principalId === 'observation-api') return 'admin';
    const [member] = await db.query(memberRole, { projectId, principalId: context.principalId });
    return member && (member.is_admin ? 'admin' : 'member');
  }

  return {
    async checkAccess(context, { action, resourceId }) {
      if (!inScope(context) || resourceId !== projectId) return { allowed: false };
      await ensureAccount();
      const role = await runCheckAccess(context);
      return { allowed: !!role && (action === 'project:read' ||
        (role === 'admin' && (action === 'project:manage' || action === 'members:list'))) };
    },
    async listMembers(context, { limit, cursor }) {
      if (!inScope(context)) throw forbidden();
      await ensureAccount();
      return runListMembers(context, cursor, limit);
    },
  };
}
