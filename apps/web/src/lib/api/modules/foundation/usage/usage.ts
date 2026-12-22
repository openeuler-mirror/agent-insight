import { createUiError } from '../../../../../i18n/client-message';
/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { requestJson } from '../../../shared/json-request';

export type UsageRange = '7' | '30' | '90' | 'all';

export interface UsageSummaryResponse {
    range: UsageRange;
    from: string | null;
    to: string;
    kpis: { users: number; uses: number };
    trend: Array<{ date: string; uses: number }>;
    features: Array<{ featureKey: string; label: string; uses: number; users: number }>;
}

export interface UsageFeatureResponse {
    featureKey: string;
    label: string;
    range: UsageRange;
    kpis: { users: number; uses: number };
    trend: Array<{ date: string; uses: number }>;
    behaviorBreakdown: Array<{ eventKey: string; label: string; count: number }>;
}

export interface UsageAccessResponse {
    enabled: boolean;
    isAdmin: boolean;
}

export function createUsageClient(transport: typeof fetch = fetch) {
  const base = '/v1/access/admin/usage';
  return {
    async access(signal?: AbortSignal): Promise<UsageAccessResponse> {
      const data = await requestJson(transport, `${base}/access`, signal) as UsageAccessResponse | undefined;
      if (typeof data?.enabled !== 'boolean' || typeof data.isAdmin !== 'boolean') {
        throw createUiError("web.errors.usage.apiResponseError", "WEB_API_RESPONSE_ERROR");
      }
      return data;
    },
    async summary(range: UsageRange, signal?: AbortSignal): Promise<UsageSummaryResponse> {
      const data = await requestJson(transport, `${base}/summary?range=${range}`, signal) as UsageSummaryResponse | undefined;
      if (!data?.kpis || !Array.isArray(data.trend) || !Array.isArray(data.features) || data.range !== range) {
        throw createUiError("web.errors.usage.apiResponseError.2", "WEB_API_RESPONSE_ERROR");
      }
      return data;
    },
    async detail(featureKey: string, range: UsageRange, signal?: AbortSignal): Promise<UsageFeatureResponse> {
      const data = await requestJson(transport, `${base}/features/${encodeURIComponent(featureKey)}?range=${range}`, signal) as UsageFeatureResponse | undefined;
      if (!data?.kpis || !Array.isArray(data.trend) || !Array.isArray(data.behaviorBreakdown) || data.range !== range || data.featureKey !== featureKey) {
        throw createUiError("web.errors.usage.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
      }
      return data;
    },
  };
}
