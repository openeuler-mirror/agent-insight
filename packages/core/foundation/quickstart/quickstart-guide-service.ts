import type { CallContext } from '../common/context/call-context';

export interface QuickstartGuideState {
  guideDisabled: boolean;
  currentStep: number;
  completedSteps: string[];
  skippedSteps: string[];
  lastShownAt: string | null;
  dismissedAt: string | null;
}

export interface QuickstartGuideService {
  readProgress(context: CallContext): Promise<QuickstartGuideState>;
  updateProgress(context: CallContext, changes: Partial<QuickstartGuideState>): Promise<QuickstartGuideState>;
}
