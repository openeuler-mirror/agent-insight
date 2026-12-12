import type { WorkbenchStaticIssue } from '../workbench-evaluation-service';
import type { WorkspaceContext } from '../../../foundation/common/context/call-context';

export interface NativeStaticIssue extends WorkbenchStaticIssue {
  readonly path: string;
  readonly suggestedFix: string;
  readonly source?: 'model';
}

export interface WorkbenchStaticReviewModel {
  readonly revision: string;
  complete(context: WorkspaceContext, prompt: string, attempt: number, timeoutMs: number): Promise<string>;
}
