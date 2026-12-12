import type { CallContext, WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { SkillFiles } from '../../../optimization/interfaces/skill-optimization-service';
import type { WorkbenchQualityRecords } from './workbench-quality-records';
import type { WorkbenchService } from '../workbench-evaluation-service';
import type { WorkbenchStaticReviewModel } from './workbench-static-check';

export type CatalogReader = WorkbenchService['getSkillVersion'];

export type SessionReader = WorkbenchService['getSession'];

export interface NativeWorkbenchQualityOptions {
  records: WorkbenchQualityRecords;
  getSession: SessionReader;
  getSkillVersion: CatalogReader;
  complete(context: WorkspaceContext, prompt: string): Promise<string>;
  staticReviewModel(context: WorkspaceContext): Promise<WorkbenchStaticReviewModel | undefined>;
  publish(context: CallContext, name: string, files: SkillFiles, operationKey: string): Promise<{ version: number }>;
  reportError?(error: unknown, context: WorkspaceContext): ApiError;
  leaseMs?: number;
}
