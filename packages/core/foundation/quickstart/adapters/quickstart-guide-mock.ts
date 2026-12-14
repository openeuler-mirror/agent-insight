import type { CallContext } from '../../common/context/call-context';
import { defaultGuideProgress } from '../quickstart-guide-input';
import type { QuickstartGuideService, QuickstartGuideState } from '../quickstart-guide-service';

export function createQuickstartGuideMock(): QuickstartGuideService {
  const progress = new Map<string, QuickstartGuideState>();
  const owner = ({ projectId, principalId }: CallContext) => JSON.stringify([projectId, principalId]);

  return {
    async readProgress(context) {
      return structuredClone(progress.get(owner(context)) ?? defaultGuideProgress());
    },
    async updateProgress(context, changes) {
      const key = owner(context);
      const updated = { ...(progress.get(key) ?? defaultGuideProgress()), ...structuredClone(changes) };
      progress.set(key, updated);
      return structuredClone(updated);
    },
  };
}
