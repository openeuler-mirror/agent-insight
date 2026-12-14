import type { CallContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { SettingDocument } from '../../../foundation/settings/setting-service';
import type { EnterpriseSkillSync, SkillFiles, SkillVersionReceipt } from '../skill-optimization-service';

export interface EnterpriseSkillSource {
  list(context: CallContext): Promise<readonly { id: string; name: string; version: string }[]>;
  download(context: CallContext, id: string): Promise<SkillFiles>;
}

export type EnterpriseSyncJournal = { lease?: string; until?: number; lastResult?: EnterpriseSkillSync };

export interface EnterpriseSkillSyncOptions {
  source?: EnterpriseSkillSource;
  journal: SettingDocument<EnterpriseSyncJournal>;
  store(context: CallContext, name: string, files: SkillFiles, key: string, lease: string): Promise<SkillVersionReceipt>;
  reportError(error: unknown, context: CallContext): ApiError;
}
