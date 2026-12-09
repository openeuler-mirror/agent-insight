import { createHash } from 'node:crypto';
import type { WorkbenchService, WorkbenchSession } from '../../evaluation/interfaces/workbench-evaluation-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { SkillGeneratorService } from '../interfaces/skill-generator-service';
import type { SkillCatalogService, SkillOptimizationService } from '../interfaces/skill-optimization-service';
import type { WorkbenchWorkspaceService } from '../interfaces/workbench-workspace-service';
import { filesDigest, missing, skillFiles, skillWorkspaceError } from '../validation/skill-workspace-input';

type WorkspaceStore = Pick<WorkbenchService, 'getSession' | 'attachWorkspaceSkill' |
  'linkWorkspaceSession' | 'getStaticEvaluation' | 'getSessionRepair'>;
type WorkspaceCatalog = SkillCatalogService & Partial<Pick<SkillOptimizationService, 'openSession' | 'getSession' | 'createCandidate'>>;
const conflict = (message: string) => skillWorkspaceError('STATE_CONFLICT', 'conflict', message);
const unavailable = () => skillWorkspaceError('WORKBENCH_STANDALONE_OPTIMIZATION_UNAVAILABLE', 'unsupported-operation',
  'Standalone optimization is not available for this workbench.');

function bound(session: WorkbenchSession) {
  if (session.skillName === null || session.workVersion === null) throw conflict('Link a Skill before continuing.');
  return { name: session.skillName, version: session.workVersion };
}

export function createWorkbenchWorkspace(workbench: WorkspaceStore, catalog: WorkspaceCatalog, generator: SkillGeneratorService): WorkbenchWorkspaceService {
  const startLocks = new Map<string, Promise<unknown>>();
  async function serialize<T>(context: CallContext, id: string, action: string, run: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([context.projectId, context.principalId, id, action]);
    const previous = startLocks.get(key);
    const current = previous ? previous.catch(() => undefined).then(run) : run();
    startLocks.set(key, current);
    try {
      return await current;
    } finally {
      if (startLocks.get(key) === current) startLocks.delete(key);
    }
  }
  return {
    async bind(context, id, name, version) {
      const skill = await catalog.getVersion(context, name, version, true);
      if (!skill.fileContents) throw missing();
      return workbench.attachWorkspaceSkill(context, id, { name, version, source: 'management', files: skill.fileContents });
    },
    async stageUpload(context, id, name, files) {
      return workbench.attachWorkspaceSkill(context, id, { name, version: 0, source: 'uploaded', files: skillFiles(files) });
    },
    async publish(context, id, confirmed) {
      return serialize(context, id, 'publish', async () => {
        const session = await workbench.getSession(context, id);
        const asset = bound(session);
        if (session.stage === 'busy') throw conflict('Wait for the active workbench task.');
        if (session.source === 'uploaded' && !confirmed) throw conflict('Confirm publication of the uploaded Skill draft.');
        if (session.source === 'generated') {
          const report = await workbench.getStaticEvaluation(context, { ...asset, sessionId: id });
          if (report.gate.state !== 'passed') throw conflict('Static evaluation must pass for the generated Skill draft.');
        }
        if (session.source === 'management') {
          const current = await catalog.getSkill(context, asset.name);
          return { skill: { name: asset.name }, version: { name: asset.name, version: asset.version, isUploaded: current.isUploaded }, session };
        }
        const key = 'workbench-publish:' + id + ':' + filesDigest(session.files);
        const version = await catalog.storeSkill(context, asset.name, session.files, true,
          session.source === 'generated' ? 'generated' : 'uploaded', key);
        const published = await workbench.attachWorkspaceSkill(context, id, {
          name: asset.name, version: version.version, source: 'management', files: session.files,
        });
        return { skill: { name: asset.name }, version, session: published };
      });
    },
    async getGeneration(context, id) {
      const result = (await workbench.getSession(context, id)).generatorSessionId;
      if (!result) throw missing();
      await generator.read(context, result);
      return { id: result };
    },
    beginGeneration(context, id) {
      return serialize(context, id, 'generation', async () => {
        const session = await workbench.getSession(context, id);
        if (session.generatorSessionId) return { generatorSessionId: session.generatorSessionId, reused: true, session };
        const generated = await generator.open(context, session.title, 'workbench-generation:' + id);
        return { generatorSessionId: generated.id, reused: false,
          session: await workbench.linkWorkspaceSession(context, id, 'generator', generated.id) };
      });
    },
    async syncGeneration(context, id) {
      const current = await workbench.getSession(context, id);
      if (!current.generatorSessionId) throw missing();
      const result = await generator.snapshot(context, current.generatorSessionId);
      const match = await catalog.listSkills(context, { search: result.name });
      const targetExists = match.items.some(skill => skill.name === result.name);
      const session = await workbench.attachWorkspaceSkill(context, id, { ...result, source: 'generated', version: 0 });
      return { kind: 'ready', session, candidateVersion: 0, targetExists };
    },
    async getOptimization(context, id) {
      const session = await workbench.getSession(context, id);
      return session.optSessionId ? { id: session.optSessionId } : workbench.getSessionRepair(context, id);
    },
    beginOptimization(context, id) {
      return serialize(context, id, 'optimization', async () => {
        const session = await workbench.getSession(context, id);
        if (session.optSessionId) return { optSessionId: session.optSessionId, reused: true, session };
        const asset = bound(session);
        if (session.source !== 'management') throw conflict('Publish the Skill draft before starting standalone optimization.');
        if (!catalog.openSession) throw unavailable();
        const key = 'workbench-optimization:' + createHash('sha256')
          .update(JSON.stringify([id, asset.name, asset.version, filesDigest(session.files)])).digest('hex');
        const optimization = await catalog.openSession(context, asset.name, asset.version, key);
        const current = await workbench.getSession(context, id);
        if (current.source !== 'management' || current.skillName !== asset.name || current.workVersion !== asset.version ||
            filesDigest(current.files) !== filesDigest(session.files)) throw conflict('The workspace Skill changed before the session could be linked.');
        return { optSessionId: optimization.id, reused: false,
          session: await workbench.linkWorkspaceSession(context, id, 'optimization', optimization.id) };
      });
    },
    async syncOptimization(context, id, source) {
      const session = await workbench.getSession(context, id);
      const asset = bound(session);
      if (!session.optSessionId) throw missing();
      if (!catalog.getSession || !catalog.createCandidate) throw unavailable();
      const optimization = await catalog.getSession(context, session.optSessionId);
      const draft = optimization.iterations.at(-1);
      if (!draft) throw conflict('Save an optimization draft before syncing a candidate.');
      const record = await catalog.createCandidate(context, asset.name, { sessionId: optimization.id, summary: draft.summary,
        baseVersion: asset.version, candidateFiles: draft.files, sourceKind: source.kind, sourceExperimentId: source.experimentId });
      return { kind: 'pending_retest', record, session };
    },
  };
}
