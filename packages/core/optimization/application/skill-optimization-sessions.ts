import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { SkillOptimizationSessionOptions, StoredOptimizationSession } from '../interfaces/internal/skill-optimization-sessions';
import type { OptimizationPlan, OptimizationSession, SkillOptimizationSessions } from '../interfaces/skill-optimization-service';
import { invalid, missing, optimizationSessionKey, skillFiles, skillWorkspaceError } from '../validation/skill-workspace-input';
import { skillEdits } from './skill-edits';
import { verifyDraftFiles } from './skill-draft-verification';

export const nativeOptimizationSessionPrefix = 'skill-opt-session-';
export const nativeOptimizationItemPrefix = 'skill-opt-item-';

function conflict(message: string) {
  return skillWorkspaceError('STATE_CONFLICT', 'conflict', message);
}

function visible(row: StoredOptimizationSession): OptimizationSession {
  const { id, title, skillName, baseVersion, updatedAt, messages, iterations, diagnosisSource } = row;
  return { id, title, skillName, baseVersion, updatedAt, messages, iterations, diagnosisSource };
}

export function createSkillOptimizationSessions(options: SkillOptimizationSessionOptions): SkillOptimizationSessions {
  const { catalog, records } = options;
  function contextOf(input: CallContext): WorkspaceContext {
    const workspaceId = 'workspaceId' in input && typeof input.workspaceId === 'string' ? input.workspaceId : input.projectId;
    if (input.projectId !== options.projectId || workspaceId !== options.projectId || !input.principalId) {
      throw new ApplicationError({ code: 'PROJECT_FORBIDDEN', category: 'forbidden', safeMessage: 'The project is unavailable.', retryable: false });
    }
    return { ...input, workspaceId };
  }
  function checkSession(row: StoredOptimizationSession, name: string, version: number) {
    if (row.skillName !== name || row.baseVersion !== version) throw missing();
  }
  async function baseOf(context: WorkspaceContext, row: StoredOptimizationSession) {
    const base = await catalog.getVersion(context, row.skillName, row.baseVersion, true);
    if (base.skill.id !== row.base.id || base.skill.digest !== row.base.digest) throw missing();
    return base;
  }
  async function issuesOf(context: WorkspaceContext, name: string, version: number, includeResolved: boolean) {
    const base = await catalog.getVersion(context, name, version, true);
    const resolutions = options.resolution(base.skill.id, version);
    const resolved = await resolutions.read(context);
    const issues = options.inspect(base.fileContents!).issues.map(issue => ({
      id: issue.id, summary: issue.summary, severity: issue.severity, category: issue.dimension,
      evidence: issue.evidence, improvementSuggestion: issue.suggestedFix, path: issue.path,
      resolvedAt: Object.hasOwn(resolved, issue.id) ? resolved[issue.id] : undefined,
    }));
    return { base, resolutions, issues: issues.filter(issue => includeResolved || !issue.resolvedAt) };
  }

  return {
    async listSessions(input, name, version) {
      const context = contextOf(input);
      const base = await catalog.getVersion(context, name, version, false);
      return records.list(context, base.skill.id, version);
    },
    async openSession(input, name, version, key) {
      const context = contextOf(input);
      const base = await catalog.getVersion(context, name, version, false);
      const operation = key === undefined ? undefined : optimizationSessionKey(key);
      const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const identity = operation === undefined ? undefined : hash(['optimization-session',context.projectId,context.workspaceId,context.principalId,operation]);
      const suffix = identity ? [identity.slice(0,8),identity.slice(8,12),identity.slice(12,16),identity.slice(16,20),identity.slice(20,32)].join('-') : randomUUID();
      const opening = operation === undefined ? undefined : { fingerprint: hash([name,version,base.skill.id,base.skill.revision,base.skill.digest]) };
      const draft: StoredOptimizationSession = {
        id: nativeOptimizationSessionPrefix + suffix, opening, title: (name + ' v' + version).slice(0, 120), skillName: name,
        baseVersion: version, updatedAt: new Date().toISOString(), base: base.skill, revision: 0, messages: [], iterations: [], applied: {}, draftSequence: 0,
      };
      await records.insert(context, draft);
      if (!opening) return visible(draft);
      const saved = await records.read(context, draft.id, true);
      if (saved.opening?.fingerprint !== opening.fingerprint) throw conflict('This request key was used for a different optimization session.');
      if (saved.closed) throw missing();
      return visible(saved);
    },
    async getSession(input, id) {
      const context = contextOf(input);
      const row = await records.read(context, id);
      const diagnosisRun = row.diagnosisRunId && options.readDiagnosisRun ? await options.readDiagnosisRun(context, row.diagnosisRunId) : undefined;
      // Completion can commit between reading the session and reading the task.
      if (diagnosisRun?.state === 'succeeded' && !row.messages.some(message => message.id === diagnosisRun.id)) {
        const updated = await records.read(context, id);
        if (updated.diagnosisRunId === diagnosisRun.id) return { ...visible(updated), diagnosisRun };
      }
      return { ...visible(row), diagnosisRun };
    },
    renameSession(input, id, title) {
      if (!title.trim() || title.length > 120) throw invalid('title');
      return records.update(contextOf(input), id, row => { row.title = title.trim(); return visible(row); });
    },
    async closeSession(input, id) {
      const context = contextOf(input);
      if ((await records.read(context, id)).diagnosisSource) throw conflict('The session is linked to a diagnosis.');
      return records.remove(context, id);
    },
    async getPlan(input, id) { return (await records.read(contextOf(input), id)).plan ?? null; },
    async createPlan(input, id, name, version) {
      const context = contextOf(input);
      const row = await records.read(context, id);
      checkSession(row, name, version);
      if (row.diagnosisSource && row.plan) return row.plan;
      if (row.plan?.status === 'draft') return row.plan;
      const { base, issues } = await issuesOf(context, name, version, false);
      if (row.base.id !== base.skill.id || row.base.digest !== base.skill.digest) throw missing();
      const plan: OptimizationPlan = {
        id: 'skill-opt-plan-' + randomUUID(), status: 'draft',
        items: issues.map((issue, index) => ({
          id: nativeOptimizationItemPrefix + id.slice(nativeOptimizationSessionPrefix.length) + '-' + randomUUID(),
          rank: index + 1, title: issue.summary, route: 'core', status: 'pending', targetFile: issue.path, rationale: issue.improvementSuggestion,
        })),
      };
      return records.update(context, id, current => { if (current.plan?.status !== 'draft') current.plan = plan; return current.plan; });
    },
    async editPlanItem(input, id, change) {
      const sessionId = nativeOptimizationSessionPrefix + id.slice(nativeOptimizationItemPrefix.length, nativeOptimizationItemPrefix.length + 36);
      return records.update(contextOf(input), sessionId, row => {
        const item = row.plan?.items.find(candidate => candidate.id === id);
        if (!item) throw missing();
        if (row.diagnosisRunId) throw conflict('The diagnosis optimization plan is already confirmed.');
        if (item.status === 'applied' || row.plan?.status === 'applied') throw conflict('The plan has already been applied.');
        if (change.route !== undefined) {
          item.route = change.route;
          item.targetFile = change.route === 'backlog' ? null : change.route === 'reference' ? 'references/optimization.md' : 'SKILL.md';
        }
        if (change.status !== undefined) item.status = change.status;
        if (change.conflictResolution !== undefined) item.rationale = change.conflictResolution;
        return item;
      });
    },
    async chat(input, command) {
      const context = contextOf(input);
      const row = await records.read(context, command.threadId);
      checkSession(row, command.skillName, command.baseVersion);
      if (row.diagnosisSource) throw conflict('Confirm the diagnosis plan in Skill Copilot before execution.');
      if (command.planId && row.plan?.id !== command.planId) throw missing();
      if (row.messages.length >= 128) throw conflict('The optimization session has reached its message capacity.');
      const base = await baseOf(context, row);
      const files = row.iterations.at(-1)?.files ?? base.fileContents!;
      const pending = command.planId ? row.plan!.items.filter(item => item.status === 'pending' && item.route !== 'backlog') : [];
      const scan = options.inspect(files);
      if (scan.redacted.size) throw conflict('Remove embedded credentials from the Skill files before requesting AI optimization.');
      const feedback = command.userFeedback || 'Apply the selected optimization plan.';
      const complete = await options.bindCompletion(context, row.id);
      const deadline = AbortSignal.timeout(300_000);
      const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
      const { restoredPaths, ...draft } = await skillEdits.propose({
        mode: 'optimization', files, feedback, earlierMessages: row.messages.slice(-8), signal, instructions: options.instructions,
        targets: pending.map(item => ({ id: item.id, path: item.targetFile, summary: item.title, suggestedFix: item.rationale })),
        async complete(prompt, step) {
          if (step.attempt > 1 && (await records.read(context, row.id)).revision !== row.revision) {
            throw conflict('The optimization session changed while the model was running. Retry the request.');
          }
          return complete({ ...context, signal }, prompt, step.attempt);
        },
      });
      signal.throwIfAborted();
      const checked = options.inspect(draft.files);
      if (checked.redacted.size || options.inspect({ 'SKILL.md': draft.summary }).redacted.size) {
        throw conflict('The proposed changes contain credentials.');
      }
      if (scan.declaredName && checked.declaredName !== scan.declaredName) throw conflict('The Skill name must be preserved.');
      const verification = verifyDraftFiles(draft.files, checked.highIssueCount, restoredPaths);
      await records.update(context, row.id, current => {
        if (current.revision !== row.revision) throw conflict('The optimization session changed while the model was running. Retry the request.');
        current.messages.push(
          { id: randomUUID(), role: 'user', content: feedback },
          { id: randomUUID(), role: 'agent', content: draft.summary, verification },
        );
      });
      return { text: draft.summary, draft: { ...draft, verification } };
    },
    saveIteration(input, id, draft) {
      const files = skillFiles(draft.files);
      return records.update(contextOf(input), id, row => {
        if (row.diagnosisSource) throw conflict('Diagnosis drafts are saved by the optimization task.');
        if (row.iterations.length >= 64) throw conflict('The optimization session has reached its draft capacity.');
        if (draft.appliedPlanItemIds?.some(item => !row.plan?.items.some(value => value.id === item && value.status === 'pending' && value.route !== 'backlog'))) {
          throw invalid('appliedPlanItemIds');
        }
        row.draftSequence = (row.draftSequence ?? row.iterations.at(-1)?.draftNumber ?? 0) + 1;
        const iteration = { ...draft, files, draftNumber: row.draftSequence };
        row.iterations.push(iteration);
        return iteration;
      });
    },
    async applyIteration(input, id, draftNumber) {
      const context = contextOf(input);
      const snapshot = await records.read(context, id);
      if (snapshot.applied[draftNumber]) return snapshot.applied[draftNumber];
      const saved = snapshot.iterations.find(value => value.draftNumber === draftNumber);
      if (!saved) throw missing();
      const original = saved.appliedPlanItemIds?.length ? (await baseOf(context, snapshot)).fileContents : undefined;
      return records.update(context, id, async (row, publish) => {
        if (row.applied[draftNumber]) return row.applied[draftNumber];
        const draft = row.iterations.find(value => value.draftNumber === draftNumber);
        if (!draft) throw missing();
        for (const itemId of draft.appliedPlanItemIds ?? []) {
          const item = row.plan?.items.find(candidate => candidate.id === itemId);
          const path = item?.targetFile;
          if (!item || item.status !== 'pending' || item.route === 'backlog' || !path ||
              !original || !Object.hasOwn(draft.files, path) || draft.files[path] === original[path]) {
            throw invalid('appliedPlanItemIds');
          }
        }
        const checks = verifyDraftFiles(draft.files, options.inspect(draft.files).highIssueCount);
        if (checks.missingReferences.length || checks.blockingFindings) {
          throw skillWorkspaceError('DRAFT_CHECK_FAILED', 'invalid-input', 'The draft has missing file references or blocking static findings.');
        }
        const result = await publish(draft.files, draft.summary);
        row.applied[draftNumber] = result;
        row.iterations = [];
        if (row.plan && draft.appliedPlanItemIds?.length) {
          for (const item of row.plan.items) {
            if (item.status === 'pending' && draft.appliedPlanItemIds.includes(item.id)) item.status = 'applied';
          }
          if (row.plan.items.every(item => item.status !== 'pending' || item.route === 'backlog')) row.plan.status = 'applied';
        }
        return result;
      });
    },
    async listPoints(input, name, version, includeResolved) {
      return (await issuesOf(contextOf(input), name, version, includeResolved)).issues;
    },
    async resolvePoints(input, name, id, pointIds) {
      const context = contextOf(input);
      const row = await records.read(context, id);
      checkSession(row, name, row.baseVersion);
      const { base, issues, resolutions } = await issuesOf(context, name, row.baseVersion, true);
      if (base.skill.id !== row.base.id || pointIds.some(point => !issues.some(issue => issue.id === point))) throw missing();
      let count = 0;
      await resolutions.update(context, current => {
        for (const point of new Set(pointIds)) {
          if (Object.hasOwn(current, point)) continue;
          current[point] = new Date().toISOString();
          count++;
        }
        return current;
      });
      return count;
    },
  };
}
