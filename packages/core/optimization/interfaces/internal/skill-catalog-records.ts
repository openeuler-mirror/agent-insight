import type { CallContext } from '../../../foundation/common/context/call-context';
import type { WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import type { SkillCatalogService, SkillFiles, SkillPublication, SkillReference, SkillVersionReceipt, SkillVersionSummary } from '../skill-optimization-service';

export type PublishOptimizationDraft = (db: WriteSession, context: CallContext, name: string, base: SkillReference,
    files: SkillFiles, changeLog: string, requireExternalVerification?: boolean, manuallyVerifiedAt?: string) => Promise<SkillPublication>;

export interface SkillCatalogRecords extends SkillCatalogService {
  activeSkillVersions(context: CallContext, names: readonly string[], verify?: readonly string[]):
    Promise<readonly { name: string; version: number; digest: string; contentSha256?: string }[]>;
  storeEnterpriseSkill(context: CallContext, name: string, files: SkillFiles, operationKey: string,
    guard: (db: WriteSession) => Promise<void>): Promise<SkillVersionReceipt>;
  publishFilesForExternalVerification(context: CallContext, name: string, files: SkillFiles, operationKey?: string): Promise<SkillVersionSummary>;
  resolveVersion(context: CallContext, reference: SkillReference): Promise<{ name: string; version: number; files: SkillFiles }>;
  publishOptimizationDraft: PublishOptimizationDraft;
}
