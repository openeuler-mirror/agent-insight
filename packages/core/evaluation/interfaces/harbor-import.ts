import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { BenchmarkManifest } from './benchmark-service';

export interface HarborImportSource {
  id: string;
  digest: string;
}

export interface HarborImportClaim extends HarborImportSource {
  ticket: string;
}

export interface HarborImportRecords {
  register(context: WorkspaceContext, sources: readonly HarborImportSource[]): Promise<readonly string[]>;
  published(context: WorkspaceContext, ids: readonly string[]): Promise<readonly (HarborImportSource & { manifest: BenchmarkManifest })[]>;
  due(context: WorkspaceContext, ids: readonly string[]): Promise<string | undefined>;
  claim(context: WorkspaceContext, source: HarborImportClaim, leaseMs: number): Promise<boolean>;
  renew(context: WorkspaceContext, claim: HarborImportClaim, leaseMs: number): Promise<boolean>;
  publish(context: WorkspaceContext, claim: HarborImportClaim, manifest: BenchmarkManifest): Promise<boolean>;
  retry(context: WorkspaceContext, claim: HarborImportClaim, delayMs: number): Promise<void>;
}
