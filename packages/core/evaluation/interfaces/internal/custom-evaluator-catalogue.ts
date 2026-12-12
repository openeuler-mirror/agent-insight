import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { CustomEvaluatorVersion } from '../custom-evaluator-service';

export interface EvaluatorVersions {
  versions: CustomEvaluatorVersion[];
  publishedVersion?: number;
}

export interface AssetRecord {
  readonly digest: string;
  readonly importToken: string;
  readonly name: string;
  readonly artifact: ArtifactRef;
}

export interface EvaluatorCatalogueRecords {
  read(context: WorkspaceContext): Promise<{ revision: string; entries: [string, EvaluatorVersions][] }>;
  compareAndSet(context: WorkspaceContext, revision: string, entries: readonly [string, EvaluatorVersions][]): Promise<string | undefined>;
  asset(context: WorkspaceContext, kind: 'token' | 'digest', selector: string): Promise<AssetRecord | undefined>;
  stagedSkill(context: WorkspaceContext, token: string): Promise<{ digest: string; folder: string; expiresAt: number } | undefined>;
  stageSkill(context: WorkspaceContext, token: string, digest: string, folder: string, now: number, expiresAt: number): Promise<void>;
  saveAsset(context: WorkspaceContext, record: AssetRecord): Promise<AssetRecord>;
}
