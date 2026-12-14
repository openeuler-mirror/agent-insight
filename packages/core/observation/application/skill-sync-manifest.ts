import type { SkillCatalogService } from '../../optimization/interfaces/skill-optimization-service';
import type { OpenCodeSkillSync } from '../interfaces/collector-integration-service';
import { observationError } from '../validation/observation-errors';

export function createSkillSyncManifest(catalog: Pick<SkillCatalogService, 'listSkills'>): Pick<OpenCodeSkillSync, 'listManifest'> {
  return {
    async listManifest(context) {
      const base = '/v1/projects/' + encodeURIComponent(context.projectId) + '/optimization/skills/';
      const skills: Awaited<ReturnType<OpenCodeSkillSync['listManifest']>>['skills'] = [];
      let cursor: string | undefined;
      do {
        context.signal?.throwIfAborted();
        const page = await catalog.listSkills(context, { cursor, source: 'uploaded', pageSize: 100 });
        for (const item of page.items) {
          const active = item.versions.find(version => version.version === item.activeVersion);
          if (!item.isUploaded || !active) continue;
          skills.push({ id: item.name, name: item.name, version: String(active.version), updatedAt: active.createdAt,
            downloadUrl: base + encodeURIComponent(item.name) + '/versions/' + active.version + '/download' });
        }
        if (page.nextCursor && page.nextCursor === cursor) {
          throw observationError('SKILL_SYNC_MANIFEST_CURSOR_STALLED', 'unavailable', 'Could not read the next Skill catalog page.');
        }
        cursor = page.nextCursor;
      } while (cursor);
      return { skills };
    },
  };
}
