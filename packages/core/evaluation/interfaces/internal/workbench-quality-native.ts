import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { WorkbenchQualityRecords } from './workbench-quality-records';
import type { WorkbenchService } from '../workbench-evaluation-service';
import type { WorkbenchStaticReviewModel } from './workbench-static-check';

export type CatalogReader = WorkbenchService['getSkillVersion'];

export interface NativeWorkbenchQualityOptions {
  records: WorkbenchQualityRecords;
  getSkillVersion: CatalogReader;
  staticReviewModel(context: WorkspaceContext, operation?: 'skill-static'): Promise<WorkbenchStaticReviewModel | undefined>;
  reportError?(error: unknown, context: WorkspaceContext): ApiError;
}
