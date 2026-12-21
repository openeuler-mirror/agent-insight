import { createUiError } from '../../../i18n/client-message';
import { createOptimizationClient, type OptimizationPoint, type OptimizationSkill, type SkillRevision } from '../../api/modules/optimization/optimization';
import { createSkillLibraryClient } from '../../api/modules/optimization/skill-library';
import { isRepairSession, type OptimizationPlan } from '../../api/modules/optimization/skill-optimization-session';
import { createSkillWorkbenchClient } from '../../api/modules/optimization/skill-workbench';
import { createWorkbenchEvaluationApi } from '../../api/modules/evaluation/workbench-evaluation';

export function optimizationNameFromSegment(segment: string) {
  try {
    const name = decodeURIComponent(segment).trim();
    return /^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,127}$/u.test(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

type Source = {
  files: Record<string, string>;
  sessionId?: string;
} & (
  | { kind: 'published'; skill: OptimizationSkill; revision: SkillRevision }
  | { kind: 'snapshot'; workbenchSessionId: string; evaluationId?: string; sessionId: string }
);

export function createOptimizationWorkspaceReader(transport: typeof fetch = fetch) {
  const library = createSkillLibraryClient(transport);
  const optimization = createOptimizationClient(transport);
  const workbench = createSkillWorkbenchClient(transport);
  const evaluation = createWorkbenchEvaluationApi(transport);

  return {
    async source(projectId: string, name: string, version: number, sessionId: string | undefined,
      workbenchSessionId: string | undefined, signal: AbortSignal): Promise<Source> {
      if (version > 0) {
        const [skill, baseline] = await Promise.all([
          library.getSkill(projectId, name, signal),
          optimization.getVersion(projectId, name, version, signal, true),
        ]);
        return { kind: 'published', skill, revision: baseline.skill, sessionId,
          files: { ...baseline.fileContents, 'SKILL.md': baseline.content } };
      }

      // v0 only exists in its workbench. A name alone cannot identify a snapshot.
      if (!workbenchSessionId) throw createUiError('optimization.workspace.missingWorkbench');
      const snapshot = await workbench.getSession(projectId, workbenchSessionId, signal);
      const repairId = snapshot.optSessionId;
      if (snapshot.skillName !== name || snapshot.workVersion !== 0 || !Object.hasOwn(snapshot.files, 'SKILL.md') ||
          !repairId || !isRepairSession(repairId) || (sessionId !== undefined && sessionId !== repairId)) {
        throw createUiError('optimization.workspace.snapshotMismatch');
      }
      const task = snapshot.tasks.find(item => item.type === 'optimization' && item.resultId === repairId);
      return { kind: 'snapshot', files: snapshot.files, workbenchSessionId, sessionId: repairId,
        evaluationId: task?.targetRef ?? undefined };
    },

    async points(projectId: string, name: string, version: number, source: Source, signal: AbortSignal,
      repairPlan?: OptimizationPlan): Promise<OptimizationPoint[]> {
      if (repairPlan) {
        // The plan pins the original blocking findings. Later evaluations must not replace them.
        const snapshot = source.kind === 'snapshot' ? source : undefined;
        const overview = await evaluation.staticEvaluation(projectId, { name, version, sessionId: snapshot?.workbenchSessionId }, signal);
        const current = overview.gate.state !== 'stale' && (!snapshot?.evaluationId || snapshot.evaluationId === overview.evaluation?.id);
        const details = new Map(current ? overview.evaluation?.issues.map(issue => [issue.id, issue]) : []);
        return repairPlan.items.map(item => {
          const issue = details.get(item.id);
          const match = issue?.severity === 'high' && issue.summary === item.title ? issue : undefined;
          return { id: item.id, summary: item.title, severity: 'high', category: match?.dimension ?? item.targetFile ?? '',
            improvementSuggestion: item.rationale || match?.suggestedFix || undefined, evidence: match?.evidence ?? undefined };
        });
      }
      if (source.kind === 'snapshot') throw createUiError('optimization.workspace.snapshotMismatch');
      const { issues } = await optimization.listPoints(projectId, name, version, signal);
      const rank = { high: 0, medium: 1, low: 2 };
      return [...issues].sort((a, b) => Number(!!a.resolvedAt) - Number(!!b.resolvedAt) || rank[a.severity] - rank[b.severity]);
    },
  };
}
