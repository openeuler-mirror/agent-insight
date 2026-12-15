import type { WorkspaceContext } from '../../../common/context/call-context';
import type { ArtifactRef } from '../../../common/shared-interfaces/artifact-ref';

export interface ArtifactUploadMetadata {
  readonly name: string;
  readonly mediaType: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface ArtifactUploadReceipt {
  readonly artifactId: string;
  readonly sha256: string;
  readonly size: number;
}

export interface ArtifactUploadTarget {
  readonly context: WorkspaceContext;
  readonly previous?: ArtifactUploadReceipt;
  reserve(): Promise<{
    associate(ref: ArtifactRef): Promise<ArtifactUploadReceipt>;
  }>;
}
