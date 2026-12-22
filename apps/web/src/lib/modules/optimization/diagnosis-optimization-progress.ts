import type { DiagnosisOptimizationRun } from '../../api/modules/optimization/skill-optimization-session';

export type DiagnosisOptimizationStepStatus = 'waiting' | 'running' | 'done' | 'failed' | 'stopped';

export function diagnosisOptimizationSteps(run: DiagnosisOptimizationRun): DiagnosisOptimizationStepStatus[] {
  const verification = run.events.findLast(event => event.kind === 'verification')?.verification;
  const generated = Boolean(verification || run.events.some(event => event.kind === 'files'));
  const behavior = run.events.findLast(event => event.kind === 'behavior');
  const blocked = verification && (verification.missingReferences.length > 0 || verification.blockingFindings > 0);
  const behaviorFailed = behavior?.status === 'failed' || (behavior?.status === 'completed' && !behavior.result.passed);
  const checked = Boolean(verification && (behavior ? behavior.status !== 'running' : run.state === 'succeeded'));
  const current = { queued: 'waiting', running: 'running', failed: 'failed', cancelled: 'stopped', succeeded: 'done' } as const;
  const status = current[run.state];

  return [
    'done',
    generated ? 'done' : status,
    blocked || behaviorFailed ? 'failed' : checked ? 'done' : generated ? status : 'waiting',
    checked ? status : 'waiting',
  ];
}
