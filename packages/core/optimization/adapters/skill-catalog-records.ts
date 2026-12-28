import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { optionalMarkdownSkillFlow, readMarkdownSkillFlow } from '../application/skill-markdown-flow';
import type { SkillCatalogRecords } from '../interfaces/internal/skill-catalog-records';
import type { SkillUsageReader } from '../interfaces/internal/skill-usage-reader';
import { filePath, filesDigest, invalid, missing, skillFiles, skillName, skillWorkspaceError } from '../validation/skill-workspace-input';
import type {
  ExternalVerificationResult, SkillCatalogQuery, SkillCatalogService, SkillFiles, SkillFlow, SkillFlowAnalyzer, SkillSummary,
  SkillPublication, SkillReference, SkillVersionReceipt, SkillVersionSummary,
} from '../interfaces/skill-optimization-service';
import { archiveSkill } from './skill-archive';

interface Scope {
  projectId: string;
  workspaceId: string;
  ownerId: string;
}

type SkillKey = Scope & { name: string };
type VersionKey = { id: string; version: number };
type OperationKey = Scope & { key: string };
type Origin = 'uploaded' | 'generated';

interface SkillRow {
  skill_id: string;
  name: string;
  description: string;
  category: string;
  origin: Origin;
  enabled: boolean;
  active_version: number;
  latest_version: number;
}

interface VersionRow {
  skill_id: string;
  version: number;
  created_at: string;
  change_log: string | null;
  optimization_verification: 'manual' | 'platform' | null;
  verification_status: 'not_required' | 'pending' | ExternalVerificationResult;
  verified_at: string | null;
  verified_by: string | null;
  verification_note: string | null;
}

interface FullVersionRow extends VersionRow {
  files_json: string;
  content_digest: string;
  flow_json: string | null;
}

const scopeValues = (scope: Scope) => [scope.projectId, scope.workspaceId, scope.ownerId];
const skillValues = (key: SkillKey) => [...scopeValues(key), key.name];
const versionValues = (key: VersionKey) => [key.id, key.version];
const operationValues = (key: OperationKey) => [...scopeValues(key), key.key];
const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const selectSkill = 'SELECT * FROM optimization_skills WHERE ' + owner + ' AND name=$4';
const byName = sql<'read', SkillKey, SkillRow>('read', 'optimization.read-skill', selectSkill, skillValues);
const byReference = sql<'read', Scope & { id: string }, SkillRow>('read', 'optimization.read-skill-reference',
  'SELECT * FROM optimization_skills WHERE ' + owner + ' AND skill_id=$4', input => [...scopeValues(input), input.id]);
const lockSkill = sql<'lock', SkillKey, SkillRow>('lock', 'optimization.lock-skill', selectSkill, skillValues);
const filter = owner + ` AND ($4::varchar IS NULL OR strpos(lower(name),lower($4)) > 0 OR strpos(lower(description),lower($4)) > 0)
  AND ($5::varchar IS NULL OR category=$5) AND ($6::varchar IS NULL OR origin=$6)`;
type Filter = Scope & { search?: string; category?: string; source?: Origin };
type AssetWrite = {
  origin?: Origin;
  files?: SkillFiles;
  content?: string;
  activate: boolean;
  changeLog?: string;
  operationKey?: string;
  verification?: 'pending';
  guard?: (db: WriteSession) => Promise<void>;
};
const filterValues = (input: Filter) => [...scopeValues(input), input.search ?? null, input.category ?? null, input.source ?? null];
const listSkills = sql<'read', Filter & { cursor?: string; offset: number; limit: number }, SkillRow>(
  'read', 'optimization.list-skills', 'SELECT * FROM optimization_skills WHERE ' + filter +
  ' AND ($7::varchar IS NULL OR name>$7) ORDER BY name LIMIT $8 OFFSET $9',
  input => [...filterValues(input), input.cursor ?? null, input.limit, input.offset],
);
const countSkills = sql<'read', Filter, { total: string }>(
  'read', 'optimization.count-skills', 'SELECT count(*)::varchar AS total FROM optimization_skills WHERE ' + filter, filterValues,
);
const countThrough = sql<'read', Filter & { cursor: string }, { total: string }>(
  'read', 'optimization.count-skills-through', 'SELECT count(*)::varchar AS total FROM optimization_skills WHERE ' + filter + ' AND name<=$7',
  input => [...filterValues(input), input.cursor],
);
const versionColumns = 'skill_id, version, created_at, change_log, optimization_verification, verification_status, verified_at, verified_by, verification_note';
const readVersions = sql<'read', { ids: readonly string[] }, VersionRow>(
  'read', 'optimization.list-skill-versions', 'SELECT ' + versionColumns +
  ' FROM optimization_skill_versions WHERE skill_id=ANY($1::varchar[]) ORDER BY version DESC',
  input => [input.ids],
);
type ActiveSkillLookup = { names: readonly string[]; verify: readonly string[] };
const readActiveSkills = sql<'read', Scope & ActiveSkillLookup, { name: string; version: number; digest: string; files_json: string | null }>(
  'read', 'optimization.read-active-skills',
  'SELECT s.name, v.version, v.content_digest AS digest, ' +
  'CASE WHEN s.name=ANY($5::varchar[]) THEN v.files_json END AS files_json FROM optimization_skills s ' +
  'JOIN optimization_skill_versions v ON v.skill_id=s.skill_id AND v.version=s.active_version ' +
  'WHERE s.project_id=$1 AND s.workspace_id=$2 AND s.owner_id=$3 AND s.name=ANY($4::varchar[])',
  input => [...scopeValues(input), input.names, input.verify],
);
const readVersion = sql<'read', VersionKey, FullVersionRow>(
  'read', 'optimization.read-skill-version',
  'SELECT * FROM optimization_skill_versions WHERE skill_id=$1 AND version=$2', versionValues,
);
const createSkill = sql<'write', SkillKey & { id: string; description: string; category: string; origin: Origin; timestamp: string }, never>(
  'write', 'optimization.create-skill', `INSERT INTO optimization_skills
    (project_id, workspace_id, owner_id, name, skill_id, description, category, origin, enabled, active_version, latest_version, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,1,$10,$10)`,
  input => [...skillValues(input), input.id, input.description, input.category, input.origin, input.origin === 'uploaded', input.timestamp], { utcParams: [10] },
);
type InsertVersion = VersionKey & {
  files: SkillFiles; changeLog?: string; status: 'not_required' | 'pending'; timestamp: string;
  optimizationVerification?: SkillVersionSummary['optimizationVerification'];
};
const insertVersion = sql<'write', InsertVersion, never>(
  'write', 'optimization.insert-skill-version', `INSERT INTO optimization_skill_versions
    (skill_id, version, content_digest, files_json, change_log, verification_status, created_at, optimization_verification)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  input => [...versionValues(input), filesDigest(input.files), JSON.stringify(input.files), input.changeLog ?? null,
    input.status, input.timestamp, input.optimizationVerification ?? null], { utcParams: [7] },
);
const updateHead = sql<'write', { id: string; timestamp: string; active: number; latest: number; description: string; category: string }, never>(
  'write', 'optimization.update-skill-head', `UPDATE optimization_skills
    SET active_version=$2, latest_version=$3, description=$4, category=$5, updated_at=$6 WHERE skill_id=$1`,
  input => [input.id, input.active, input.latest, input.description, input.category, input.timestamp], { utcParams: [6] },
);
const setEnabled = sql<'write', { id: string; enabled: boolean; timestamp: string }, never>(
  'write', 'optimization.set-skill-enabled',
  'UPDATE optimization_skills SET enabled=$2, updated_at=$3 WHERE skill_id=$1',
  input => [input.id, input.enabled, input.timestamp], { utcParams: [3] },
);
const deleteSkill = sql<'write', { id: string }, never>(
  'write', 'optimization.delete-skill', 'DELETE FROM optimization_skills WHERE skill_id=$1', input => [input.id],
);
const deleteVersion = sql<'write', VersionKey, never>(
  'write', 'optimization.delete-skill-version', 'DELETE FROM optimization_skill_versions WHERE skill_id=$1 AND version=$2', versionValues,
);
const verifyVersion = sql<'write', VersionKey & { status: ExternalVerificationResult; timestamp: string; operator: string; note?: string }, VersionRow>(
  'write', 'optimization.verify-skill-version', `UPDATE optimization_skill_versions SET verification_status=$3, verified_at=$4,
    verified_by=$5, verification_note=$6 WHERE skill_id=$1 AND version=$2 RETURNING ` + versionColumns,
  input => [...versionValues(input), input.status, input.timestamp, input.operator, input.note?.trim() || null], { utcParams: [4] },
);
const saveFlow = sql<'write', VersionKey & { flow: SkillFlow }, never>(
  'write', 'optimization.save-skill-flow', 'UPDATE optimization_skill_versions SET flow_json=$3 WHERE skill_id=$1 AND version=$2',
  input => [...versionValues(input), JSON.stringify(input.flow)],
);
const readReceipt = sql<'read', OperationKey, { request_digest: string; receipt_json: string }>(
  'read', 'optimization.read-skill-write', 'SELECT request_digest, receipt_json FROM optimization_skill_write_receipts WHERE ' + owner +
   ' AND operation_key=$4', operationValues,
);
const saveReceipt = sql<'write', OperationKey & { digest: string; receipt: SkillVersionReceipt }, never>(
  'write', 'optimization.save-skill-write', `INSERT INTO optimization_skill_write_receipts
    (project_id, workspace_id, owner_id, operation_key, request_digest, receipt_json) VALUES ($1,$2,$3,$4,$5,$6)`,
  input => [...operationValues(input), input.digest, JSON.stringify(input.receipt)],
);

function filesOf(row: FullVersionRow): SkillFiles {
  return JSON.parse(row.files_json) as SkillFiles;
}

function iso(timestamp: string) {
  return new Date(timestamp).toISOString();
}

function versionSummary(row: VersionRow): SkillVersionSummary {
  const summary: SkillVersionSummary = { version: row.version, createdAt: iso(row.created_at), ...(row.change_log && { changeLog: row.change_log }) };
  if (row.optimization_verification) summary.optimizationVerification = row.optimization_verification;
  if (row.verification_status === 'pending') summary.externalVerification = { status: 'pending' };
  if (row.verification_status === 'passed' || row.verification_status === 'failed') {
    if (!row.verified_at || !row.verified_by) throw new Error('The verified Skill version has incomplete persistence data.');
    summary.externalVerification = {
      status: row.verification_status, verifiedAt: iso(row.verified_at), verifiedBy: row.verified_by,
      ...(row.verification_note && { note: row.verification_note }),
    };
  }
  return summary;
}

function summary(row: SkillRow, versions: readonly VersionRow[]): SkillSummary {
  return {
    name: row.name, description: row.description, category: row.category, canManage: true,
    isUploaded: row.enabled, activeVersion: row.active_version, versions: versions.map(versionSummary),
  };
}

function metadata(name: string, files: SkillFiles) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/u.exec(files['SKILL.md'])?.[1] ?? '';
  return {
    description: /^description:\s*([^\r\n]+)/mu.exec(frontmatter)?.[1]?.trim().slice(0, 4096) || name,
    category: /^category:\s*([^\r\n]+)/mu.exec(frontmatter)?.[1]?.trim().slice(0, 128) || 'general',
  };
}

function conflict(message: string) {
  return skillWorkspaceError('STATE_CONFLICT', 'conflict', message);
}

async function versionById(session: ReadSession, id: string, version: number) {
  const [row] = await session.query(readVersion, { id, version });
  if (!row) throw missing();
  return row;
}

export function createSkillCatalogRecords(runner: TransactionRunner<WorkspaceContext>, projectId: string, usage?: SkillUsageReader,
  analyzeFlow?: SkillFlowAnalyzer): SkillCatalogRecords {
  const operations = registerTransactions(runner, 'workspace', 'optimization.skill-catalog');
  const runSaveAsset = operations.transaction('save-asset', async (
    db, _context, key: (Scope & { key: string }) | undefined, args: AssetWrite, fingerprint: string,
    selector: Scope & { name: string }, snapshot: SkillFiles | undefined,
  ) => {
    if (key) {
      const [prior] = await db.query(readReceipt, key);
      if (prior) {
        await args.guard?.(db);
        if (prior.request_digest !== fingerprint) throw conflict('This request key was already used for a different Skill write.');
        return JSON.parse(prior.receipt_json) as SkillVersionReceipt;
      }
    }
    const [head] = await db.lockRows(lockSkill, selector, 'exclusive');
    await args.guard?.(db);
    let receipt: SkillVersionReceipt;
    if (head) {
      const files = snapshot ?? skillFiles({ ...filesOf(await versionById(db, head.skill_id, head.active_version)), 'SKILL.md': args.content ?? '' });
      const row = await appendVersion(db, head, files, args.activate, args.verification ?? 'not_required', args.changeLog);
      receipt = { name: head.name, version: row.version, isUploaded: head.enabled };
    } else {
      if (!snapshot || !args.origin) throw missing();
      receipt = await insertInitialSkill(db, selector, snapshot, args.origin);
    }
    if (key) await db.execute(saveReceipt, { ...key, digest: fingerprint, receipt });
    return receipt;
  });
  const runStoreVersionedSkill = operations.transaction('store-versioned-skill', async (
    db, _context, selector: SkillKey, input: Parameters<SkillCatalogService['storeVersionedSkill']>[2],
  ): Promise<SkillVersionReceipt> => {
    const [head] = await db.lockRows(lockSkill, selector, 'exclusive');
    if (!head) {
      if (!input.createIfMissing) throw missing();
      return insertInitialSkill(db, selector, skillFiles({ 'SKILL.md': input.renderContent(1) }), 'uploaded');
    }
    const versions = await db.query(readVersions, { ids: [head.skill_id] });
    for (const row of versions) {
      if (!input.createIfMissing && row.change_log !== input.changeLog) continue;
      const stored = await versionById(db, head.skill_id, row.version);
      if (filesOf(stored)['SKILL.md'] === input.renderContent(row.version)) {
        return { name: head.name, version: row.version, isUploaded: head.enabled };
      }
    }
    const active = await versionById(db, head.skill_id, head.active_version);
    const files = skillFiles({ ...filesOf(active), 'SKILL.md': input.renderContent(head.latest_version + 1) });
    const { version } = await appendVersion(db, head, files, false, 'not_required', input.changeLog);
    return { name: head.name, version, isUploaded: head.enabled };
  });
  const runActiveSkills = operations.snapshot('read-active-skills', async (db, context, lookup: ActiveSkillLookup) => {
    if (!lookup.names.length) return [];
    const rows = await db.query(readActiveSkills, { ...scope(context), ...lookup });
    return rows.map(row => ({ name: row.name, version: row.version, digest: row.digest,
      ...(row.files_json && { contentSha256: createHash('sha256').update(JSON.parse(row.files_json)['SKILL.md']).digest('hex') }) }));
  });
  const runResolveVersion = operations.snapshot('resolve-version', async (db, context, reference: SkillReference, version: number) => {
    const [head] = await db.query(byReference, { ...scope(context), id: reference.id });
    if (!head) throw missing();
    const row = await versionById(db, head.skill_id, version);
    if (row.content_digest !== reference.digest) throw conflict('The Skill evidence does not match the stored version.');
    return { name: head.name, version, files: filesOf(row) };
  });
  const runListSkills = operations.snapshot('list-skills', async (
    db, _context, selector: Filter, offset: number, query: SkillCatalogQuery, pageSize: number,
  ) => {
    const [{ total: count }] = await db.query(countSkills, selector);
    const rows = await db.query(listSkills, { ...selector, offset, cursor: query.cursor, limit: pageSize + 1 });
    const selected = rows.slice(0, pageSize);
    const versions = selected.length ? await db.query(readVersions, { ids: selected.map(row => row.skill_id) }) : [];
    const total = Number(count);
    const [{ total: cursorOffset }] = query.cursor ? await db.query(countThrough, { ...selector, cursor: query.cursor }) : [{ total: offset }];
    return {
      items: selected.map(row => summary(row, versions.filter(version => version.skill_id === row.skill_id))),
      nextCursor: rows.length > pageSize ? selected.at(-1)?.name : undefined,
      total, page: Math.floor(Number(cursorOffset) / pageSize) + 1, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)),
    };
  });

  function contextOf(input: CallContext): WorkspaceContext {
    const workspaceId = 'workspaceId' in input ? input.workspaceId : input.projectId;
    if (input.projectId !== projectId || workspaceId !== projectId || !input.principalId) {
      throw new ApplicationError({ code: 'PROJECT_FORBIDDEN', category: 'forbidden', safeMessage: '没有该项目的访问权限。', retryable: false });
    }
    return { ...input, workspaceId };
  }

  function scope(context: WorkspaceContext): Scope {
    return { projectId: context.projectId, workspaceId: context.workspaceId, ownerId: context.principalId };
  }

  function timestamp() {
    return new Date().toISOString();
  }

  async function findSkill(db: ReadSession, context: WorkspaceContext, name: string) {
    const [row] = await db.query(byName, { ...scope(context), name: skillName(name) });
    if (!row) throw missing();
    return row;
  }

  async function lockSkillForUpdate(db: WriteSession, context: WorkspaceContext, name: string) {
    const [row] = await db.lockRows(lockSkill, { ...scope(context), name: skillName(name) }, 'exclusive');
    if (!row) throw missing();
    return row;
  }

  async function insertInitialSkill(db: WriteSession, selector: SkillKey, files: SkillFiles, origin: Origin): Promise<SkillVersionReceipt> {
    const id = randomUUID();
    const time = timestamp();
    await db.execute(createSkill, { ...selector, id, ...metadata(selector.name, files), origin, timestamp: time });
    await db.execute(insertVersion, { id, version: 1, files, status: 'not_required', timestamp: time });
    return { name: selector.name, version: 1, isUploaded: origin === 'uploaded' };
  }

  async function appendVersion(db: WriteSession, skill: SkillRow, files: SkillFiles,
    activate: boolean, status: InsertVersion['status'], changeLog?: string,
    optimizationVerification?: SkillVersionSummary['optimizationVerification']): Promise<SkillVersionSummary> {
    const version = skill.latest_version + 1;
    if (version > 2_147_483_647) throw conflict('The Skill has reached its version limit.');
    const time = timestamp();
    const id = skill.skill_id;
    await db.execute(insertVersion, { id, version, files, status, changeLog, optimizationVerification, timestamp: time });
    const nextMetadata = activate ? metadata(skill.name, files) : { description: skill.description, category: skill.category };
    await db.execute(updateHead, {
      id, active: activate ? version : skill.active_version, latest: version, ...nextMetadata, timestamp: time,
    });
    return { version, createdAt: time, ...(changeLog && { changeLog }), ...(optimizationVerification && { optimizationVerification }),
      ...(status === 'pending' && { externalVerification: { status } }) };
  }

  async function saveAsset(input: CallContext, name: string, args: AssetWrite) {
    const context = contextOf(input);
    const selector = { ...scope(context), name: skillName(name) };
    const snapshot = args.files && skillFiles(args.files);
    const key = args.operationKey === undefined ? undefined : { ...scope(context), key: args.operationKey };
    if (key && !/^[!-~]{1,256}$/u.test(key.key)) throw invalid('Idempotency-Key');
    const fingerprint = createHash('sha256').update(JSON.stringify([
      selector.name, args.origin, args.activate, snapshot ? filesDigest(snapshot) : args.content, args.changeLog,
      ...(args.verification ? [args.verification] : []),
    ])).digest('hex');

    try {
      return await runSaveAsset(context, key, args, fingerprint, selector, snapshot);
    } catch (error) {
      if (!hasStorageUniqueConflict(error)) throw error;
      return runSaveAsset(context, key, args, fingerprint, selector, snapshot);
    }
  }

  const runGetSkill = operations.snapshot('get-skill', async (db, context, name: string, previewVersion?: number) => {
    const skill = await findSkill(db, context, name);
    const row = await versionById(db, skill.skill_id, previewVersion ?? skill.active_version);
    const versions = await db.query(readVersions, { ids: [skill.skill_id] });
    return { ...summary(skill, versions), files: Object.entries(filesOf(row)).map(([path, content]) => ({
      path, size: Buffer.byteLength(content), executable: false,
    })) };
  });
  const runListVersionSummaries = operations.snapshot('list-version-summaries', async (db, context, name: string, version?: number) => {
    const skill = await findSkill(db, context, name);
    if (version !== undefined) await versionById(db, skill.skill_id, version);
    return (await db.query(readVersions, { ids: [skill.skill_id] })).map(versionSummary);
  });
  const runGetVersion = operations.snapshot('get-version', async (db, context, name: string, version: number, includeFiles?: boolean) => {
    const skill = await findSkill(db, context, name);
    const row = await versionById(db, skill.skill_id, version);
    const files = filesOf(row);
    return { name: skill.name, version, activeVersion: skill.active_version, content: files['SKILL.md'], files: Object.keys(files),
      ...(includeFiles && { fileContents: files }),
      skill: { id: skill.skill_id, revision: String(version), digest: row.content_digest } };
  });
  const runGetFile = operations.snapshot('get-file', async (db, context, name: string, version: number, file: string) => {
    const skill = await findSkill(db, context, name);
    const files = filesOf(await versionById(db, skill.skill_id, version));
    if (!Object.hasOwn(files, filePath(file))) throw missing();
    const content = files[file];
    return { isText: true as const, content, size: Buffer.byteLength(content), truncated: false };
  });
  const runActivateVersion = operations.transaction('activate-version', async (db, context, name: string, version: number) => {
    const skill = await lockSkillForUpdate(db, context, name);
    const row = await versionById(db, skill.skill_id, version);
    if (row.verification_status !== 'not_required' && row.verification_status !== 'passed') {
      throw skillWorkspaceError('VERIFICATION_REQUIRED', 'conflict', 'This Skill version requires successful external verification before activation.');
    }
    await db.execute(updateHead, { id: skill.skill_id, active: version, latest: skill.latest_version, timestamp: timestamp(),
      ...metadata(skill.name, filesOf(row)) });
    return { name: skill.name, version, isUploaded: skill.enabled };
  });
  const runRecordVerification = operations.transaction('record-verification', async (
    db, context, name: string, version: number, result: ExternalVerificationResult, note?: string,
  ) => {
    const skill = await lockSkillForUpdate(db, context, name);
    const row = await versionById(db, skill.skill_id, version);
    if (row.verification_status === 'not_required') throw conflict('This Skill version was not published for external verification.');
    if (skill.active_version === version && result === 'failed') throw conflict('Activate another version before recording a failed result.');
    if ((result !== 'passed' && result !== 'failed') || (note !== undefined && (note.length > 2000 || note.includes('\0')))) {
      throw invalid('verification');
    }
    const { rows: [updated] } = await db.execute(verifyVersion, {
      id: skill.skill_id, version, status: result, operator: context.principalId, note, timestamp: timestamp(),
    });
    return versionSummary(updated);
  });
  const runToggleSkill = operations.transaction('toggle-skill', async (db, context, name: string, enabled: boolean) => {
    const skill = await lockSkillForUpdate(db, context, name);
    await db.execute(setEnabled, { id: skill.skill_id, enabled, timestamp: timestamp() });
  });
  const runDeleteSkill = operations.transaction('delete-skill', async (db, context, name: string) => {
    const skill = await lockSkillForUpdate(db, context, name);
    await db.execute(deleteSkill, { id: skill.skill_id });
  });
  const runDeleteVersion = operations.transaction('delete-version', async (db, context, name: string, version: number) => {
    const skill = await lockSkillForUpdate(db, context, name);
    if (skill.active_version === version) throw conflict('The active Skill version cannot be deleted.');
    if (!(await db.execute(deleteVersion, { id: skill.skill_id, version })).affectedRows) throw missing();
  });
  const runDownloadVersion = operations.snapshot('download-version', async (db, context, name: string, version: number) => {
    const skill = await findSkill(db, context, name);
    return archiveSkill(filesOf(await versionById(db, skill.skill_id, version)));
  });
  const runGetFlow = operations.snapshot('get-flow', async (db, context, name: string, version: number) => {
    const skill = await findSkill(db, context, name);
    const row = await versionById(db, skill.skill_id, version);
    return row.flow_json ? JSON.parse(row.flow_json) as SkillFlow : { parsed: false as const };
  });
  const readFlowSource = operations.snapshot('read-flow-source', async (db, context, name: string, version: number) => {
    const skill = await findSkill(db, context, name);
    const row = await versionById(db, skill.skill_id, version);
    return { id: skill.skill_id, digest: row.content_digest, savedFlow: row.flow_json, content: filesOf(row)['SKILL.md'] };
  });
  const saveParsedFlow = operations.transaction('parse-flow', async (db, context, name: string, version: number,
    baseline: { id: string; digest: string; savedFlow: string | null }, flow: SkillFlow) => {
    const skill = await lockSkillForUpdate(db, context, name);
    const row = await versionById(db, skill.skill_id, version);
    if (skill.skill_id !== baseline.id || row.content_digest !== baseline.digest) throw conflict('The Skill version changed while the workflow was being parsed.');
    if (row.flow_json && row.flow_json !== baseline.savedFlow) return JSON.parse(row.flow_json) as SkillFlow;
    await db.execute(saveFlow, { id: skill.skill_id, version, flow });
    return flow;
  });
  const runReadVersionSummary = operations.snapshot('read-version-summary', async (db, context, name: string, version: number) => {
    const skill = await findSkill(db, context, name);
    return versionSummary(await versionById(db, skill.skill_id, version));
  });

  return {
    async resolveVersion(input, reference) {
      const context = contextOf(input);
      const version = Number(reference.revision.replace(/^v/, ''));
      if (!Number.isSafeInteger(version) || version < 1) throw missing();
      return runResolveVersion(context, reference, version);
    },
    async publishOptimizationDraft(db, input, name, base, files, changeLog, requireExternalVerification = false, manuallyVerifiedAt) {
      const [head] = await db.lockRows(lockSkill, { ...scope(contextOf(input)), name: skillName(name) }, 'exclusive');
      if (!head || head.skill_id !== base.id) throw missing();
      const baseRow = await versionById(db, base.id, Number(base.revision.replace(/^v/, '')));
      if (baseRow.content_digest !== base.digest) throw conflict('The base Skill version has changed.');
      const draft = skillFiles(files);
      let version = await appendVersion(db, head, draft, !requireExternalVerification,
        requireExternalVerification ? 'pending' : 'not_required', changeLog,
        requireExternalVerification ? (manuallyVerifiedAt ? 'manual' : 'platform') : undefined);
      if (requireExternalVerification && manuallyVerifiedAt) {
        const { rows: [updated] } = await db.execute(verifyVersion, {
          id: head.skill_id, version: version.version, status: 'passed', operator: input.principalId, timestamp: manuallyVerifiedAt,
        });
        version = versionSummary(updated);
      }
      const flow = optionalMarkdownSkillFlow(draft['SKILL.md'], version.createdAt);
      if (flow.parsed) await db.execute(saveFlow, { id: head.skill_id, version: version.version, flow });
      const versions = await db.query(readVersions, { ids: [head.skill_id] });
      const active = requireExternalVerification ? head : { ...head, ...metadata(head.name, draft), active_version: version.version };
      return { skill: summary(active, versions), version };
    },
    async getEnterpriseSync(input) {
      contextOf(input);
      return { enabled: false, isSyncing: false };
    },
    async syncEnterprise(input) {
      contextOf(input);
      throw skillWorkspaceError('ENTERPRISE_PROVIDER_REQUIRED', 'unsupported-operation', 'An enterprise Skill provider is required.');
    },
    async listSkills(input, query: SkillCatalogQuery) {
      const context = contextOf(input);
      const pageSize = query.pageSize ?? 20;
      const offset = query.cursor ? 0 : ((query.page ?? 1) - 1) * pageSize;
      const selector = { ...scope(context), search: query.search, category: query.category,
        source: query.source === 'all' ? undefined : query.source };
      return runListSkills(context, selector, offset, query, pageSize);
    },
    activeSkillVersions: (input, names, verify = names) => runActiveSkills(contextOf(input), { names, verify }),
    getSkill: (input, name, previewVersion) => runGetSkill(contextOf(input), name, previewVersion),
    async versionStatistics(input, name) {
      const context = contextOf(input);
      const versions = await runListVersionSummaries(context, name);
      if (!usage) throw skillWorkspaceError('USAGE_PROJECTION_REQUIRED', 'unsupported-operation', 'Skill usage requires indexed Trace data.');
      return usage.statistics(context, skillName(name), versions);
    },
    async listLogs(input, name, version, page = { limit: 50 }) {
      const context = contextOf(input);
      const versions = await runListVersionSummaries(context, name, version);
      if (!usage) throw skillWorkspaceError('USAGE_PROJECTION_REQUIRED', 'unsupported-operation', 'Skill execution history requires indexed Trace data.');
      return usage.logs(context, skillName(name), versions, page, version);
    },
    getVersion: (input, name, version, includeFiles) => runGetVersion(contextOf(input), name, version, includeFiles),
    getFile: (input, name, version, file) => runGetFile(contextOf(input), name, version, file),
    storeSkill: (input, name, files, activate, origin = 'uploaded', operationKey) =>
      saveAsset(input, name, { origin, files, activate, operationKey }),
    createVersion: (input, name, content, changeLog, operationKey) =>
      saveAsset(input, name, { content, changeLog, activate: false, operationKey }),
    async storeVersionedSkill(input, name, versioned) {
      const context = contextOf(input);
      const selector = { ...scope(context), name: skillName(name) };
      try {
        return await runStoreVersionedSkill(context, selector, versioned);
      } catch (error) {
        if (!versioned.createIfMissing || !hasStorageUniqueConflict(error)) throw error;
        return runStoreVersionedSkill(context, selector, versioned);
      }
    },
    activateVersion: (input, name, version) => runActivateVersion(contextOf(input), name, version),
    recordExternalVerification: (input, name, version, result, note) => runRecordVerification(contextOf(input), name, version, result, note),
    toggleSkill: (input, name, enabled) => runToggleSkill(contextOf(input), name, enabled),
    deleteSkill: (input, name) => runDeleteSkill(contextOf(input), name),
    deleteVersion: (input, name, version) => runDeleteVersion(contextOf(input), name, version),
    downloadVersion: (input, name, version) => runDownloadVersion(contextOf(input), name, version),
    getFlow: (input, name, version) => runGetFlow(contextOf(input), name, version),
    async parseFlow(input, name, version) {
      const context = contextOf(input);
      const baseline = await readFlowSource(context, name, version);
      const flow = await analyzeFlow?.(context, baseline.content) ?? readMarkdownSkillFlow(baseline.content, timestamp());
      context.signal?.throwIfAborted();
      return saveParsedFlow(context, name, version, baseline, flow);
    },
    storeEnterpriseSkill(input, name, files, operationKey, guard) {
      return saveAsset(input, name, { files, origin: 'uploaded', activate: true, operationKey, guard });
    },
    async publishFilesForExternalVerification(input, name, files, operationKey) {
      const { version } = await saveAsset(input, name, { files, activate: false, verification: 'pending', operationKey });
      return runReadVersionSummary(contextOf(input), name, version);
    },
  };
}
