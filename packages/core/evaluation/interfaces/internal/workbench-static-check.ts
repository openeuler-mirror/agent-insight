import type { WorkbenchStaticIssue } from '../workbench-evaluation-service';

export interface NativeStaticIssue extends WorkbenchStaticIssue {
  readonly path: string;
  readonly suggestedFix: string;
}
