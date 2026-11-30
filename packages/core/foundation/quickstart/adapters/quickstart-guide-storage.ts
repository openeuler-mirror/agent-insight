import type { CallContext } from '../../common/context/call-context';
import { createSettingDocument } from '../../settings/adapters/setting-transactions';
import type { TransactionRunner } from '../../storage/storage-interfaces/transaction-session';
import { defaultGuideProgress } from '../quickstart-guide-input';
import type { QuickstartGuideService, QuickstartGuideState } from '../quickstart-guide-service';

export function createStoredQuickstartGuide(runner: TransactionRunner<CallContext>): QuickstartGuideService {
  const progress = createSettingDocument<QuickstartGuideState>(runner, 'quickstart', 'principal', defaultGuideProgress);
  return {
    readProgress: progress.read,
    updateProgress: (context, changes) => progress.update(context, current => ({ ...current, ...changes })),
  };
}
