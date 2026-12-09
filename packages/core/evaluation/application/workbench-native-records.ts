import type { NativeWorkbenchExperiment } from '../interfaces/internal/workbench-native-records';


export function nextWorkbenchWork(experiment: NativeWorkbenchExperiment, now = Date.now()) {
  if (!experiment.runId || experiment.cancelled || experiment.deleted) return null;
  if (experiment.cases.some(item => item.state === 'pending')) return new Date(now).toISOString();
  return experiment.watch?.dueAt ?? null;
}
