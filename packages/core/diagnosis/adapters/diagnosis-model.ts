import type { AgentRuntimeProvider } from '../../foundation/agent-runtime';
import { diagnosisError } from '../validation/diagnosis-input';

/** Bind diagnosis to the same configured runtime used by the platform. */
export function createDiagnosisModel(options: {runtime?: AgentRuntimeProvider}) {
  return {
    async select() {
      const runtime = options.runtime;
      if (!runtime) throw diagnosisError('DIAGNOSIS_MODEL_REQUIRED', 'unavailable', 'Configure the platform OpenCode runtime before starting diagnosis.');
      return runtime.modelBinding ?? 'runtime:' + runtime.key + ':' + runtime.version;
    },
  };
}
