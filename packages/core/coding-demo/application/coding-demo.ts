import { createHash, randomBytes } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { DeviceLifecycleService } from '../../foundation/device-management/device-lifecycle-service';
import type { TraceDiagnosisService } from '../../diagnosis/interfaces/execution-diagnosis-service';
import type { ObservationBrowserService } from '../../observation/interfaces/observation-browser-service';
import type { TraceTagService } from '../../observation/interfaces/trace-service';
import type { SkillCatalogService } from '../../optimization/interfaces/skill-optimization-service';
import { codingDemoCapability } from '../../foundation/device-protocol/coding-demo';
import type { CodingDemoService, DemoAction, DemoView } from '../interfaces/coding-demo-service';
import type { CodingDemoDeviceRuns } from '../interfaces/internal/coding-demo-device-runs';
import type { CodingDemoRecords } from '../interfaces/internal/coding-demo-records';
import { DEMO_RUN_STEPS, DEMO_SCENARIO, DEMO_SKILL_NAME,
  type DemoReadiness, type DemoRunStep, type DemoRunView, type DemoSessionView, type DemoStep } from '../interfaces/types';
import { buildComparison } from './comparison';
import { createInitialState, DemoStateError, stepStatus, transition, type DemoEvent } from './state-machine';

type Dependencies = {
  records: CodingDemoRecords;
  devices: Pick<DeviceLifecycleService, 'listRegistered'>;
  runs: CodingDemoDeviceRuns;
  browser: Pick<ObservationBrowserService, 'listExecutions' | 'getTraceListStatistics' | 'deleteExecutions'>;
  tags: Pick<TraceTagService, 'listTags' | 'createTag' | 'addExecutionTags'>;
  diagnosis: Pick<TraceDiagnosisService, 'getDebug' | 'submitDebug' | 'importReport'>;
  skills: Pick<SkillCatalogService, 'getSkill' | 'getVersion' | 'getFile' | 'storeSkill' | 'createVersion' | 'activateVersion'>;
  modelReady(context: WorkspaceContext): Promise<boolean>;
  files: Readonly<Record<string, string>>;
  baselineSkill: string;
  optimizedSkill: string;
};
const clock = () => new Date().toISOString();
const freshId = (kind: 'demo' | 'run') => kind + '_' + randomBytes(12).toString('hex');
const latest = (session: DemoSessionView, step: DemoRunStep) => [...session.runs].reverse().find(run => run.step === step);
const missing = (error: unknown) => error instanceof ApplicationError && error.definition.category === 'not-found';
const conflict = (error: unknown) => error instanceof ApplicationError && error.definition.category === 'conflict';
const running = (run: DemoRunView) => run.status === 'pending' || run.status === 'running';
const tagName = '示例数据';

function failure(code: string, message: string, category: 'not-found' | 'conflict' | 'invalid-input' = 'conflict') {
  return new ApplicationError({ code, category, safeMessage: message, retryable: category === 'conflict' });
}

function applyEvent(session: DemoSessionView, step: DemoStep, event: DemoEvent): DemoSessionView {
  try {
    const { state, sessionCompleted } = transition(session.state, step, event);
    return { ...session, state, currentStep: state.currentStep, updatedAt: clock(),
      status: sessionCompleted ? 'completed' : session.status };
  } catch (error) {
    if (error instanceof DemoStateError) throw failure(error.code, error.message);
    throw error;
  }
}

export function createCodingDemoService(d: Dependencies): CodingDemoService {
  function requireSession(session?: DemoSessionView) {
    if (!session) throw failure('DEMO_SESSION_NOT_FOUND', 'Coding Demo session not found.', 'not-found');
    return session;
  }

  async function readiness(context: WorkspaceContext, selected?: string | null): Promise<DemoReadiness> {
    const [statistics, modelReady, devices] = await Promise.all([
      d.browser.getTraceListStatistics(context, { scope: 'main', limit: 1 }),
      d.modelReady(context), d.devices.listRegistered(context),
    ]);
    const clients = devices.filter(device => device.status !== 'unbound').map(device => {
      const hasOpenCode = device.platforms.some(platform => platform.id === 'opencode');
      return { clientId: device.id, hostname: device.hostname || device.name, status: device.status, lastSeenAt: device.lastSeenAt,
        agentVersion: device.agentVersion ?? null, hasOpenCode, supportsDemo: hasOpenCode &&
          (device.commands ?? []).some(command => command.type === codingDemoCapability.type
            && command.version === codingDemoCapability.version) };
    });
    const online = clients.filter(client => client.supportsDemo && client.status === 'online');
    return { access: { ready: statistics.total > 0, traceCount: statistics.total }, model: { ready: modelReady },
      clients, selectedClientId: selected || (online.length === 1 ? online[0].clientId : null) };
  }

  async function attachTag(context: WorkspaceContext, executionId: string) {
    const find = async () => (await d.tags.listTags(context)).find(tag => tag.kind === 'business' && tag.name === tagName);
    let tag = await find();
    if (!tag) {
      try { tag = await d.tags.createTag(context, { name: tagName, kind: 'business', description: null, color: '#7c3aed' }); }
      catch (error) { if (!conflict(error)) throw error; tag = await find(); }
    }
    if (tag) await d.tags.addExecutionTags(context, executionId, [tag.id]);
  }

  async function selectExecution(context: WorkspaceContext, run: DemoRunView) {
    if (!run.traceId) return undefined;
    return (await d.browser.listExecutions(context, { traceId: run.traceId, scope: 'main', limit: 1 })).items[0];
  }

  async function skillFor(context: WorkspaceContext, run: DemoRunView) {
    if (run.skillVersion === null) return undefined;
    return (await d.skills.getFile(context, DEMO_SKILL_NAME, run.skillVersion, 'SKILL.md')).content;
  }

  async function reconcile(context: WorkspaceContext, session: DemoSessionView) {
    if (session.status !== 'active' && session.status !== 'completed') return session;
    for (const run of session.runs) {
      if (!session.clientId || !run.commandId || (!running(run) && (run.executionId || !run.traceId))) continue;
      const receipt = running(run) ? await d.runs.result(context, session.clientId, run.commandId).catch((error: unknown) => {
        // The device was unbound or reassigned: the owner can no longer read its receipts.
        if (error instanceof ApplicationError && error.definition.category === 'forbidden') {
          return { state: 'failed' as const, errorCode: 'DEMO_CLIENT_UNAVAILABLE' };
        }
        throw error;
      }) : undefined;
      if (receipt?.state === 'missing') {
        // The run was persisted but the command was never enqueued (process interrupted in between).
        await d.runs.ensure(context, session.id, session.clientId, run, d.files, await skillFor(context, run));
        continue;
      }
      if (receipt?.state === 'queued' || receipt?.state === 'received') continue;
      const result = receipt?.state === 'processed'
        ? { ...run, status: 'succeeded', acceptance: receipt.acceptance, traceId: receipt.traceId, completedAt: clock() }
        : receipt?.state === 'failed' ? { ...run, status: 'failed', errorCode: receipt.errorCode || 'DEMO_STEP_FAILED', completedAt: clock() } : run;
      const execution = await selectExecution(context, result);
      if (execution) {
        result.executionId = execution.executionId;
        result.taskId = execution.taskId || null;
      }
      if (result === run && !execution) continue;
      session = requireSession(await d.records.change(context, session.id, current => {
        if (current.status === 'reset' || current.status === 'resetting') return current;
        const saved = current.runs.find(item => item.id === run.id);
        if (!saved || (receipt && !running(saved))) return current;
        const runs = current.runs.map(item => item.id === run.id ? result : item);
        let next = { ...current, runs, updatedAt: clock(), ...(run.step === 'baseline' && result.acceptance ? { baseline: result.acceptance } : {}) };
        const step = run.step as DemoStep;
        if (run.step !== 'verify' && receipt && stepStatus(current.state, step).runId === run.id
          && stepStatus(current.state, step).status === 'running') {
          next = applyEvent(next, step, receipt.state === 'failed'
            ? { type: 'fail', errorCode: result.errorCode ?? undefined }
            : { type: 'complete', runId: run.id, commandId: run.commandId ?? undefined });
        }
        return next;
      }));
      if (execution && session.status === 'active') await attachTag(context, execution.executionId);
    }
    return session;
  }

  // A late request may still carry the state of a superseded diagnosis attempt. It must only
  // touch the session when the attempt key and execution it started with are still current.
  function currentAttempt(current: DemoSessionView, attempt: { key?: string; executionId?: string }, execution: string) {
    return stepStatus(current.state, 'diagnose').status === 'running'
      && current.state.diagnosisAttemptKey === attempt.key
      && current.state.diagnosisExecutionId === attempt.executionId
      && latest(current, 'round1')?.executionId === execution;
  }

  async function resumeDiagnosis(context: WorkspaceContext, session: DemoSessionView) {
    if (stepStatus(session.state, 'diagnose').status !== 'running' || session.state.diagnosisRunId) return session;
    const execution = latest(session, 'round1')?.executionId;
    if (!execution) return session;
    const attempt = { key: session.state.diagnosisAttemptKey, executionId: session.state.diagnosisExecutionId };
    const fail = async (code: string) => requireSession(await d.records.change(context, session.id, current =>
      currentAttempt(current, attempt, execution) ? applyEvent(current, 'diagnose', { type: 'fail', errorCode: code }) : current));
    if (session.state.diagnosisExecutionId && session.state.diagnosisExecutionId !== execution) {
      return fail('DEMO_DIAGNOSIS_SUBMIT_FAILED');
    }
    const key = attempt.key;
    if (key) {
      try {
        // submitDebug is idempotent for the same key and force flag, so recovery can safely retry
        // a submission that was persisted just before the process exited.
        await d.diagnosis.submitDebug(context, execution, { force: session.state.diagnosisForce === true, key });
        return session;
      } catch (error) {
        return fail(error instanceof ApplicationError ? error.definition.code : 'DEMO_DIAGNOSIS_SUBMIT_FAILED');
      }
    }
    // Sessions created before the recovery key existed can still be unstuck once the task is gone.
    try {
      if ((await d.diagnosis.getDebug(context, execution)).row) return session;
    } catch (error) {
      return fail(error instanceof ApplicationError ? error.definition.code : 'DEMO_DIAGNOSIS_SUBMIT_FAILED');
    }
    return fail('DEMO_DIAGNOSIS_SUBMIT_FAILED');
  }

  async function refreshDiagnosis(context: WorkspaceContext, session: DemoSessionView) {
    if (stepStatus(session.state, 'diagnose').status !== 'running') return session;
    const execution = latest(session, 'round1')?.executionId;
    if (!execution) return session;
    // Capture the attempt this read belongs to before the asynchronous diagnosis lookup.
    const attempt = { key: session.state.diagnosisAttemptKey, executionId: session.state.diagnosisExecutionId };
    const result = await d.diagnosis.getDebug(context, execution);
    if (!result.report && result.row?.status !== 'failed' && result.row?.status !== 'skipped') return session;
    const imported = result.report?.findings.length ? await d.diagnosis.importReport(context, execution, result.report.generatedAt) : undefined;
    return requireSession(await d.records.change(context, session.id, current => {
      // A rerun may have started a new attempt while this request was waiting for the report.
      if (!currentAttempt(current, attempt, execution)) return current;
      const next = applyEvent(current, 'diagnose', result.row?.status === 'failed'
        ? { type: 'fail', errorCode: result.row.error?.code } : { type: 'complete' });
      return imported ? { ...next, state: { ...next.state, diagnosisRunId: imported.runId } } : next;
    }));
  }

  // The front matter is the version identity that OpenCode reports back in the Trace. Dispatch,
  // evidence collection and diagnosis all resolve the Skill by that number, so the stored content
  // must carry the platform-assigned version instead of the version embedded in the source file.
  function withSkillVersion(content: string, version: number): string {
    const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(content);
    if (!frontMatter) throw failure('DEMO_SKILL_INVALID', 'The Demo Skill has no version front matter.', 'invalid-input');
    const lines = frontMatter[1].split(/\r?\n/);
    const positions = lines.flatMap((line, index) => /^version[ \t]*:/.test(line) ? [index] : []);
    if (positions.length !== 1) throw failure('DEMO_SKILL_INVALID', 'The Demo Skill needs one version field.', 'invalid-input');
    lines[positions[0]] = 'version: ' + version;
    return '---\n' + lines.join('\n') + '\n---\n' + content.slice(frontMatter[0].length);
  }

  // Reuse an existing version when the catalog already holds the same content under the same
  // change-log marker, so a retried publish or a second Demo session does not append duplicates.
  async function storeSkillVersion(context: WorkspaceContext, content: string, changeLog: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const skill = await d.skills.getSkill(context, DEMO_SKILL_NAME);
      for (const summary of skill.versions) {
        if (summary.changeLog !== changeLog) continue;
        const source = await d.skills.getVersion(context, DEMO_SKILL_NAME, summary.version, false).catch((error: unknown) => {
          if (missing(error)) return undefined;
          throw error;
        });
        if (source?.content === withSkillVersion(content, summary.version)) return summary.version;
      }
      const next = Math.max(0, ...skill.versions.map(summary => summary.version)) + 1;
      const created = await d.skills.createVersion(context, DEMO_SKILL_NAME, withSkillVersion(content, next), changeLog);
      if (created.version === next) return created.version;
      // Another writer appended the predicted version first; retry with the current catalog head.
    }
    throw failure('DEMO_SKILL_VERSION_CONFLICT', 'The Demo Skill changed while publishing a version.');
  }

  async function ensureSkill(context: WorkspaceContext) {
    let current;
    try { current = await d.skills.getSkill(context, DEMO_SKILL_NAME); }
    catch (error) {
      if (!missing(error)) throw error;
      const seeded = await d.skills.storeSkill(context, DEMO_SKILL_NAME,
        { 'SKILL.md': withSkillVersion(d.baselineSkill, 1) }, true, 'uploaded', 'coding-demo-seed');
      if (seeded.version === 1) return 1;
    }
    const skill = current ?? await d.skills.getSkill(context, DEMO_SKILL_NAME);
    for (const summary of skill.versions) {
      const source = await d.skills.getVersion(context, DEMO_SKILL_NAME, summary.version, false).catch((error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
      });
      if (source?.content === withSkillVersion(d.baselineSkill, summary.version)) return summary.version;
    }
    return storeSkillVersion(context, d.baselineSkill, 'Coding Agent Demo baseline');
  }

  // The confirm transition is the mutual exclusion point: whichever of confirm/skip wins the
  // session row lock advances the state. Publishing happens afterwards and is idempotent, so a
  // crash in between is retried on the next read instead of activating a Skill for a skipped step.
  async function publishOptimizedSkill(context: WorkspaceContext, session: DemoSessionView) {
    if (stepStatus(session.state, 'optimize').status !== 'done' || session.state.optimizedSkillVersion !== undefined) return session;
    const version = await storeSkillVersion(context, d.optimizedSkill, 'coding-demo-optimize-' + session.id);
    await d.skills.activateVersion(context, DEMO_SKILL_NAME, version);
    return requireSession(await d.records.change(context, session.id, current => {
      if (current.status !== 'active' || stepStatus(current.state, 'optimize').status !== 'done'
        || current.state.optimizedSkillVersion !== undefined) return current;
      return { ...current, updatedAt: clock(), state: { ...current.state,
        optimizedSkillVersion: version, optimizePublishedVersion: version } };
    }));
  }

  async function settle(context: WorkspaceContext, session: DemoSessionView) {
    return publishOptimizedSkill(context,
      await refreshDiagnosis(context, await resumeDiagnosis(context, await reconcile(context, session))));
  }

  async function view(context: WorkspaceContext, original?: DemoSessionView): Promise<DemoView> {
    const session = original?.status === 'reset' ? null : original || null;
    const environment = await readiness(context, session?.clientId);
    if (!session || session.status === 'resetting' || session.currentStep !== 'compare') return { session, readiness: environment };
    const metrics = async (step: DemoRunStep) => {
      const run = latest(session, step);
      if (!run) return null;
      const row = await selectExecution(context, run);
      const children = run.traceId
        ? await d.browser.getTraceListStatistics(context, { traceId: run.traceId, scope: 'subagent', limit: 1 }) : null;
      return { ...run, execution: row ? { tokens: row.tokens ?? null, cost: row.cost ?? null, latency: row.latencyMs ?? null,
        toolCallErrors: row.toolCallErrorCount ?? null, subagentCount: children?.total ?? 0 } : null };
    };
    const [baseline, v1, v2] = await Promise.all([metrics('baseline'), metrics('round1'), metrics('round2')]);
    const initial = session.state.initialSkillVersion ?? null;
    const optimized = session.state.optimizedSkillVersion ?? null;
    const versions = await Promise.all([...new Set([initial, optimized])].flatMap(version => version === null ? [] : [
      d.skills.getVersion(context, DEMO_SKILL_NAME, version, true).then(value => ({
        version, label: DEMO_SKILL_NAME, content: value.content, changeLog: null, createdAt: null,
        files: Object.entries(value.fileContents ?? {}).map(([path, content]) => ({ path, content })),
      })),
    ]));
    return { session, readiness: environment, comparison: buildComparison({ baseline, v1, v2 }),
      skills: { skillName: DEMO_SKILL_NAME, initialVersion: initial, currentVersion: optimized ?? initial,
        publishedVersion: optimized, optimized: optimized !== null && initial !== optimized, versions } };
  }

  async function reset(context: WorkspaceContext, session: DemoSessionView, action: Extract<DemoAction, { type: 'reset' }>) {
    if (action.deleteTraces && !action.confirm) throw failure('DEMO_DELETE_CONFIRM_REQUIRED', 'Confirm deletion of Demo Traces.', 'invalid-input');
    if (session.status === 'reset') return view(context);
    if (action.deleteTraces) {
      session = await settle(context, session);
      if (stepStatus(session.state, 'diagnose').status === 'running') {
        throw failure('DEMO_DIAGNOSIS_ACTIVE', 'Wait for diagnosis to finish before deleting Demo Traces.');
      }
      const id = session.id;
      session = requireSession(await d.records.change(context, id, current => {
        if (current.status === 'reset') return current;
        if (current.runs.some(running)) throw failure('DEMO_RUN_IN_PROGRESS', 'Wait for device results before deleting Demo Traces.');
        if (stepStatus(current.state, 'diagnose').status === 'running') {
          throw failure('DEMO_DIAGNOSIS_ACTIVE', 'Wait for diagnosis to finish before deleting Demo Traces.');
        }
        return { ...current, status: 'resetting' };
      }));
      if (session.status === 'reset') return view(context);
      for (const run of session.runs) {
        if (!run.traceId) continue;
        const executionId = run.executionId || (await selectExecution(context, run))?.executionId;
        if (!executionId) throw failure('DEMO_TRACE_PENDING', 'Wait for the Demo Trace to finish indexing.');
        try { await d.browser.deleteExecutions(context, { executionId }); } catch (error) { if (!missing(error)) throw error; }
      }
    } else if (session.status === 'resetting') {
      throw failure('DEMO_RESET_IN_PROGRESS', 'Retry the pending Demo Trace deletion.');
    }
    await d.records.change(context, session.id, current => ({ ...current, status: 'reset', state: createInitialState(), currentStep: 'access', updatedAt: clock() }));
    return view(context);
  }

  return {
    async current(context) {
      const session = await d.records.current(context);
      return view(context, session && await settle(context, session));
    },
    async refresh(context, id) {
      const session = requireSession(await d.records.get(context, id));
      return view(context, await settle(context, session));
    },
    async createSession(context, clientId) {
      const environment = await readiness(context, clientId);
      const selected = clientId || environment.selectedClientId;
      if (!selected) throw failure('DEMO_CLIENT_REQUIRED', 'Select a connected OpenCode device.');
      const client = environment.clients.find(item => item.clientId === selected);
      if (!client || !client.supportsDemo || client.status !== 'online') {
        throw failure('DEMO_CLIENT_NOT_FOUND', 'The selected OpenCode device is unavailable.', 'not-found');
      }
      const version = await ensureSkill(context);
      const now = clock();
      const session = await d.records.create(context, {
        id: freshId('demo'), scenario: DEMO_SCENARIO, status: 'active', clientId: selected,
        currentStep: 'access', state: { ...createInitialState(), initialSkillVersion: version }, baseline: null,
        skillName: DEMO_SKILL_NAME, createdAt: now, updatedAt: now, runs: [],
      });
      return view(context, session);
    },
    async apply(context, id, action) {
      let session = requireSession(await d.records.get(context, id));
      if (action.type === 'reset') return reset(context, session, action);
      session = await settle(context, session);
      const update = async (change: (current: DemoSessionView) => DemoSessionView) =>
        requireSession(await d.records.change(context, id, current => {
          if (current.status !== 'active') throw failure('DEMO_SESSION_INACTIVE', 'The Coding Demo session is closed.');
          return change(current);
        }));
      const { step } = action;
      if (action.type === 'skip') return view(context, await update(current => applyEvent(current, step, { type: 'skip' })));
      if (action.type === 'confirm') {
        const next = await update(current => applyEvent(current, step, { type: 'confirm' }));
        return view(context, step === 'optimize' ? await publishOptimizedSkill(context, next) : next);
      }
      if (step === 'access' || step === 'model') {
        const environment = await readiness(context, session.clientId);
        return view(context, await update(current => applyEvent(applyEvent(current, step, { type: 'run' }), step,
          environment[step].ready ? { type: 'complete' } : { type: 'fail', errorCode: 'DEMO_READINESS_FAILED' })));
      }
      if (step === 'diagnose') {
        const execution = latest(session, 'round1')?.executionId;
        if (!execution) throw failure('DEMO_TRACE_PENDING', 'Wait for the first round Trace to finish indexing.');
        // settle() has already re-submitted a persisted intent; a retry while it is running is a no-op.
        if (stepStatus(session.state, step).status === 'running') return view(context, session);
        const force = stepStatus(session.state, step).status === 'failed';
        const executionKey = createHash('sha256').update(execution).digest('hex').slice(0, 16);
        const attemptKey = 'coding-demo-' + id + '-' + executionKey + '-' + freshId('run');
        session = await update(current => {
          const next = applyEvent(current, step, { type: 'run' });
          return { ...next, state: { ...next.state, diagnosisAttemptKey: attemptKey, diagnosisForce: force,
            diagnosisExecutionId: execution } };
        });
        return view(context, await settle(context, session));
      }
      if (!DEMO_RUN_STEPS.some(value => value === step)) throw failure('DEMO_STEP_INVALID', 'This Demo step is confirmed in the wizard.', 'invalid-input');
      const clientId = session.clientId;
      const client = clientId ? (await readiness(context, clientId)).clients.find(item => item.clientId === clientId) : undefined;
      if (!clientId || !client || !client.supportsDemo || client.status !== 'online') {
        throw failure('DEMO_CLIENT_REQUIRED', 'Select a connected OpenCode device.');
      }
      const version = step === 'round1' ? session.state.initialSkillVersion : step === 'round2'
        ? session.state.optimizedSkillVersion ?? session.state.initialSkillVersion : undefined;
      const skill = version === undefined ? undefined : (await d.skills.getFile(context, DEMO_SKILL_NAME, version, 'SKILL.md')).content;
      const runId = freshId('run');
      const run: DemoRunView = { id: runId, step: step as DemoRunStep, version: step === 'round1' ? 'v1' : step === 'round2' ? 'v2' : 'none',
        skillName: version ? DEMO_SKILL_NAME : null, skillVersion: version ?? null, taskId: null, executionId: null,
        commandId: runId, status: 'pending', acceptance: null, errorCode: null, errorMessage: null, startedAt: clock(), completedAt: null };
      session = await update(current => {
        const next = applyEvent(current, step, { type: 'run' });
        next.state.steps[step] = { ...stepStatus(next.state, step), runId };
        return { ...next, clientId, runs: [...current.runs, run] };
      });
      try { await d.runs.enqueue(context, id, clientId, run, d.files, skill); }
      catch (error) {
        await update(current => {
          const runs = current.runs.map(item => item.id === run.id ? { ...item, status: 'failed', completedAt: clock() } : item);
          return { ...applyEvent(current, step, { type: 'fail' }), runs };
        });
        throw error;
      }
      return view(context, session);
    },
  };
}
