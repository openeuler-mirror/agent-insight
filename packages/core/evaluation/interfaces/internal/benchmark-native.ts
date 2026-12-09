import type { DeviceLifecycleService } from '../../../foundation/device-management/device-lifecycle-service';
import type { ArtifactStore } from '../../../foundation/storage';
import type { BenchmarkEvaluationDispatch, BenchmarkManifest, BenchmarkService } from '../benchmark-service';
import type { NativeBenchmarkRecords } from './benchmark-native-records';

export interface NativeBenchmarkConfig {
  records: NativeBenchmarkRecords;
  artifacts: ArtifactStore;
  manifest: BenchmarkManifest;
  signingKey: string;
  devices: Pick<DeviceLifecycleService, 'listRegistered'>;
  dispatchEvaluation?: (task: BenchmarkEvaluationDispatch, signal?: AbortSignal) => Promise<void>;
  reporter?: (error: unknown) => void;
  faultModes?: BenchmarkService['faultModes'];
  deviceLeaseMs?: number;
  now?: () => number;
}
