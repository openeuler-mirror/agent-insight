import { createHash, randomUUID } from 'node:crypto';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { SettingDocument } from '../../foundation/settings/setting-service';
import type { EnterpriseSkillSync, SkillCatalogService, SkillFiles, SkillVersionReceipt } from '../interfaces/skill-optimization-service';
import { filesDigest, skillFiles, skillName, skillWorkspaceError } from '../validation/skill-workspace-input';

export interface EnterpriseSkillSource {
  list(context: CallContext): Promise<readonly { id: string; name: string; version: string }[]>;
  download(context: CallContext, id: string): Promise<SkillFiles>;
}

export type EnterpriseSyncJournal = { lease?: string; until?: number; lastResult?: EnterpriseSkillSync };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const busy = () => skillWorkspaceError('ENTERPRISE_SYNC_IN_PROGRESS', 'conflict', 'An enterprise Skill sync is already running.');

export function requireEnterpriseSyncLease(row: EnterpriseSyncJournal, lease: string) {
  if (row.lease !== lease || (row.until ?? 0) <= Date.now()) throw busy();
}

export function createEnterpriseSkillSync(options: {
  source?: EnterpriseSkillSource;
  journal: SettingDocument<EnterpriseSyncJournal>;
  store(context: CallContext, name: string, files: SkillFiles, key: string, lease: string): Promise<SkillVersionReceipt>;
  reportError(error: unknown, context: CallContext): ApiError;
}): Pick<SkillCatalogService, 'syncEnterprise' | 'getEnterpriseSync'> {
  const { journal, source, store } = options;
  return {
    async getEnterpriseSync(context) {
      const saved = source ? await journal.read(context) : {};
      return { enabled: !!source, isSyncing: (saved.until ?? 0) > Date.now(), lastResult: saved.lastResult };
    },
    async syncEnterprise(context) {
      if (!source) throw skillWorkspaceError('ENTERPRISE_PROVIDER_REQUIRED', 'unsupported-operation', 'Configure an enterprise Skill provider.');
      const lease = randomUUID();
      await journal.update(context, row => {
        if ((row.until ?? 0) > Date.now()) throw busy();
        return { ...row, lease, until: Date.now() + 60_000 };
      });
      try {
        const entries = await source.list(context);
        const results: EnterpriseSkillSync['results'] = [];
        for (const entry of entries) {
          await journal.update(context, row => {
            requireEnterpriseSyncLease(row, lease);
            return { ...row, until: Date.now() + 60_000 };
          });
          try {
            const name = skillName(entry.name);
            const files = skillFiles(await source.download(context, entry.id));
            const key = 'enterprise-sync-' + digest([entry.id, entry.version, name, filesDigest(files)]);
            const receipt = await store(context, name, files, key, lease);
            results.push({ skillName: name, version: receipt.version, success: true });
          } catch (error) {
            if (error instanceof ApplicationError && error.definition.code === 'OPTIMIZATION_ENTERPRISE_SYNC_IN_PROGRESS') throw error;
            results.push({ skillName: entry.name, success: false, error: options.reportError(error, context) });
          }
        }
        const successCount = results.filter(result => result.success).length;
        const result = { results, totalSkills: entries.length, successCount, failedCount: results.length - successCount };
        await journal.update(context, row => {
          requireEnterpriseSyncLease(row, lease);
          return { lastResult: result };
        });
        return result;
      } finally {
        await journal.update(context, row => row.lease === lease ? { lastResult: row.lastResult } : row);
      }
    },
  };
}
