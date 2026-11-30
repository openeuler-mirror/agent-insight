import { ApplicationError } from '../common/errors/runtime';
import type { QuickstartGuideState } from './quickstart-guide-service';

export function defaultGuideProgress(): QuickstartGuideState {
  return { guideDisabled: false, currentStep: 0, completedSteps: [], skippedSteps: [], lastShownAt: null, dismissedAt: null };
}

export function invalidQuickstartUpdate() {
  return new ApplicationError({
    code: 'QUICKSTART_GUIDE_INVALID_UPDATE', category: 'invalid-input',
    safeMessage: 'Invalid quick start progress update.', retryable: false,
  });
}

function steps(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(step => typeof step === 'string' && step.length > 0) &&
    new Set(value).size === value.length;
}

function optionalTime(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && Number.isFinite(Date.parse(value)));
}

const validators = {
  guideDisabled: (value: unknown) => typeof value === 'boolean',
  currentStep: (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
  completedSteps: steps,
  skippedSteps: steps,
  lastShownAt: optionalTime,
  dismissedAt: optionalTime,
} satisfies Record<keyof QuickstartGuideState, (value: unknown) => boolean>;

export function parseQuickstartUpdate(value: unknown): Partial<QuickstartGuideState> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidQuickstartUpdate();
  const entries = Object.entries(value);
  if (!entries.length || entries.some(([key, field]) =>
    !Object.hasOwn(validators, key) || !validators[key as keyof QuickstartGuideState](field))) throw invalidQuickstartUpdate();
  return value as Partial<QuickstartGuideState>;
}
