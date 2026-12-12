
import type { Experiment, FrozenExperimentPlan } from '../interfaces/experiment-service';

export function experimentView(row: Omit<Experiment, 'plan'> & { plan: FrozenExperimentPlan }): Experiment {
  const { cases, runtimeVersion, customEvaluatorSnapshots, ...plan } = row.plan;
  return { id: row.id, name: row.name, createdAt: row.createdAt, state: row.state, plan };
}
