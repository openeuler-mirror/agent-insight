import { createUiError } from '../../../../../i18n/client-message';
import { requestResponse } from '../../../shared/json-request';

export interface QuickstartGuideState {
  guideDisabled: boolean;
  currentStep: number;
  completedSteps: string[];
  skippedSteps: string[];
  lastShownAt: string | null;
  dismissedAt: string | null;
}

const endpoint = '/v1/platform/guide';

function identifiers(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isOptionalDate(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
}

export function createQuickstartGuideApi(transport: typeof fetch = fetch) {
  async function state(signal?: AbortSignal, update?: Partial<QuickstartGuideState>): Promise<QuickstartGuideState> {
    const response = await requestResponse(transport, endpoint, signal, update ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update),
    } : undefined);
    const data = await response.json().catch(() => undefined) as Partial<QuickstartGuideState> | undefined;
    if (!data || typeof data.guideDisabled !== 'boolean' || typeof data.currentStep !== 'number' ||
        !Number.isSafeInteger(data.currentStep) || data.currentStep < 0 ||
        !identifiers(data.completedSteps) || !identifiers(data.skippedSteps) ||
        !isOptionalDate(data.lastShownAt) || !isOptionalDate(data.dismissedAt)) {
      throw createUiError("web.errors.quickstartGuide.apiResponseError", "WEB_API_RESPONSE_ERROR");
    }
    const { guideDisabled, currentStep, completedSteps, skippedSteps, lastShownAt, dismissedAt } = data;
    return { guideDisabled, currentStep, completedSteps, skippedSteps, lastShownAt, dismissedAt };
  }

  return {
    read: (signal?: AbortSignal) => state(signal),
    update: (update: Partial<QuickstartGuideState>, signal?: AbortSignal) => state(signal, update),
  };
}
