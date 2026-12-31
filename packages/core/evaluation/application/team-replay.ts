import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { isEnterpriseEvaluationAgent, isTeamCommand } from '../../foundation/device-protocol/evaluation-execution';
import type { ExperimentService, FrozenExperimentPlan, OptimizationRound } from '../interfaces/experiment-service';
import type { ExperimentRecords } from '../interfaces/internal/experiment-records';
import { experimentError, isOrdinaryExperimentId, validateExperimentTarget } from '../validation/experiment-input';
import { pinnedTeamSnapshot } from './experiment-management';
import { acceptsSkillVerdict, compareVerifiedCases } from './optimization-source';

const invalid = () => experimentError('TEAM_RETEST_REQUIRED', 'conflict', '请核对集群来源、执行版本和完整的团队复测结果。');
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createTeamReplay(options: {
  experiments: Pick<ExperimentService, 'report'> & Partial<Pick<ExperimentService, 'start' | 'cancel' | 'listDeviceExecutionTargets'>>;
  ordinaryRecords?: Pick<ExperimentRecords, 'create' | 'findCreate'>;
  readExperimentPlan(context: WorkspaceContext, id: string): Promise<FrozenExperimentPlan>;
}) {
  const { experiments, ordinaryRecords: records } = options;
  async function read(context: WorkspaceContext, id: string) {
    if (!isOrdinaryExperimentId(id)) throw invalid();
    const plan = await options.readExperimentPlan(context, id);
    if (plan.mode !== 'device_execute_then_score' || !plan.collaboration ||
        plan.deviceSelection.platform !== 'openjiuwen' || !isEnterpriseEvaluationAgent(plan.deviceSelection.agent) ||
        !plan.cases.length || !plan.evaluators.length || new Set(plan.cases.map(item => item.id)).size !== plan.cases.length) throw invalid();
    const { experiment, results } = await experiments.report(context, id);
    if (experiment.state !== 'completed' || results.length !== plan.cases.length * plan.evaluators.length) throw invalid();
    const cases = plan.cases.map(item => {
      const rows = results.filter(row => row.caseId === item.id);
      const snapshot = pinnedTeamSnapshot(rows);
      if (!snapshot || rows.length !== plan.evaluators.length || rows.some(row => row.status !== 'scored' ||
          !Number.isFinite(row.score) || row.maximum <= row.minimum || row.traceId !== snapshot.traceId || !row.teamSnapshot) ||
          plan.evaluators.some(ref => rows.filter(row => row.evaluator.key === ref.key &&
            row.evaluator.version === ref.version).length !== 1)) throw invalid();
      return { id: item.id, input: item.input, expectedOutput: item.reference, output: rows[0].actualOutput,
        results: rows, snapshot };
    });
    return { id, plan, cases, name: experiment.name, digest: digest([plan, cases]) };
  }

  return (asset: { name: string; version: number; digest: string }, owner: {
    member: string; rootTraceId?: string; revision?: string;
  }) => ({
    async diagnosisSource(context: WorkspaceContext, id: string) {
      const run = await read(context, id);
      if (run.plan.teamReplay || !owner.rootTraceId || !owner.revision) throw invalid();
      const failedCases = new Map(run.cases.filter(item => item.snapshot.traceId === owner.rootTraceId &&
        item.snapshot.revision === owner.revision && item.results.some(row =>
          row.status === 'scored' && (row.score < row.maximum || !acceptsSkillVerdict(row))))
        .map(item => [item.id, item.snapshot.traceId]));
      return { id, name: run.name, skill: asset.name, version: asset.version, traceSource: 'generate' as const,
        digest: run.digest, caseCount: run.cases.length, failedCases };
    },
    async start(context: WorkspaceContext, operation: OptimizationRound, sourceDigest: string,
      files: Readonly<Record<string, string>>, attempt?: string) {
      const original = await read(context, operation.sourceExperimentId);
      if (original.plan.teamReplay || original.digest !== sourceDigest || !records || !experiments.start) throw invalid();
      const trial = { member: owner.member, skill: { name: asset.name, version: asset.version, files } };
      if (!isTeamCommand({ ...original.plan.collaboration, trial })) throw invalid();
      const plan = { ...original.plan, teamReplay: { operation, sourceDigest, trial } };
      if (Buffer.byteLength(JSON.stringify(plan)) > 4 * 1024 ** 2) throw invalid();
      const key = 'team-replay-' + digest([operation, attempt]);
      const requestDigest = digest(plan);
      const prior = await records.findCreate(context, key);
      if (prior && prior.requestDigest !== requestDigest) throw invalid();
      if (!prior) {
        if (!experiments.listDeviceExecutionTargets) throw invalid();
        const { agents } = await experiments.listDeviceExecutionTargets(context);
        validateExperimentTarget(original.plan, agents, original.cases.length, original.plan.cases.some(item => item.faultInjectionType !== undefined));
      }
      const experiment = prior?.experiment ?? await records.create(context, {
        id: randomUUID(), name: original.name.slice(0, 70) + ' · ' + asset.name.slice(0, 24) + ' v' + asset.version + '.' + operation.round,
        createdAt: new Date().toISOString(), plan, key, requestDigest,
      });
      await experiments.start(context, experiment.id, key);
      return experiment.id;
    },
    async result(context: WorkspaceContext, id: string, sourceId: string, sourceDigest: string,
      active: () => Promise<void>, threshold?: number, protect?: boolean) {
      for (;;) {
        context.signal?.throwIfAborted();
        await active();
        const { experiment } = await experiments.report(context, id);
        if (experiment.state === 'completed') break;
        if (!['queued', 'running'].includes(experiment.state)) throw invalid();
        await wait(750, undefined, { signal: context.signal });
      }
      const original = await read(context, sourceId);
      const current = await read(context, id);
      const { teamReplay, ...baseline } = current.plan;
      if (original.digest !== sourceDigest || teamReplay?.sourceDigest !== sourceDigest ||
          teamReplay.operation.sourceExperimentId !== sourceId || teamReplay.trial.member !== owner.member ||
          teamReplay.trial.skill.name !== asset.name || teamReplay.trial.skill.version !== asset.version ||
          !isDeepStrictEqual(original.plan, baseline) || current.cases.some(item =>
            original.cases.some(row => row.snapshot.traceId === item.snapshot.traceId))) throw invalid();
      return compareVerifiedCases(original, current, threshold, protect);
    },
    async cancel(context: WorkspaceContext, id: string, taskId: string) {
      const plan = await options.readExperimentPlan(context, id);
      if (plan.teamReplay?.operation.taskId !== taskId) return;
      const { experiment } = await experiments.report(context, id);
      if (['queued', 'running'].includes(experiment.state)) await experiments.cancel?.(context, id);
    },
  });
}
