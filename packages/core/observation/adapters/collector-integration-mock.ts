import type { SkillCatalogService } from '../../optimization/interfaces/skill-optimization-service';
import { buildOfflineModelReply } from '../../foundation/task-model/application/offline-model';
import type { CaptureModelService } from '../interfaces/capture-model-service';
import { observationError } from '../validation/observation-errors';
import { createSkillSyncManifest } from '../application/skill-sync-manifest';
import type { OpenCodeSkillSync } from '../interfaces/collector-integration-service';

export { createLangfuseTraceIntake } from './langfuse-trace-intake';

export function createOpenCodeSkillSync(catalog: Pick<SkillCatalogService, 'listSkills' | 'downloadVersion'>): OpenCodeSkillSync {
  const synchronized = new Map<string, Uint8Array>();
  return {
    ...createSkillSyncManifest(catalog),
    async syncVersion(context, { skillId, version }) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(skillId) ||
        !/^[1-9]\d{0,14}$/.test(version) || !Number.isSafeInteger(Number(version))) {
        throw observationError('OPENCODE_SKILL_SYNC_INVALID', 'invalid-input', 'Use a listed Skill identifier and version.');
      }
      const archive = await catalog.downloadVersion(context, skillId, Number(version));
      const scope = [context.projectId, context.workspaceId, context.principalId, skillId, version];
      const key = JSON.stringify(scope);
      const prior = synchronized.get(key);
      if (prior) {
        if (!Buffer.from(prior).equals(archive)) {
          throw observationError('OPENCODE_SKILL_VERSION_CHANGED', 'conflict', 'The registered Skill version no longer has the synchronized bytes.');
        }
        return { success: true, skillId, version };
      }
      synchronized.set(key, Uint8Array.from(archive));
      return { success: true, skillId, version };
    },
  };
}

export function createCaptureModelMock(): CaptureModelService {
  return {
    async forward(context, path, input) {
      context.signal?.throwIfAborted();
      return buildOfflineModelReply(path, input);
    },
  };
}
