import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { SkillBenchmarkSamples } from '../benchmark-service';
import type { WeightedEvaluationPoint } from '../evaluation-configuration-service';

export interface BenchmarkConfigurationDraft {
  readonly routing: readonly { query: string; routingIntent: string; routingAnchors: readonly string[] }[];
  readonly outcome?: { query: string; standardAnswer: string; keyActions: readonly WeightedEvaluationPoint[]; rootCauses: readonly WeightedEvaluationPoint[] };
}

export interface BenchmarkConfigurationWriter {
  appendGeneratedBenchmark(context: WorkspaceContext, skill: SkillBenchmarkSamples['skill'], input: BenchmarkConfigurationDraft):
    Promise<Pick<SkillBenchmarkSamples, 'created' | 'skipped' | 'inventory'>>;
}
