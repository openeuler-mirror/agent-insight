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

function normalizeUrl(value: string | undefined, label: string): string | undefined {
  const configured = value?.trim()
  if (!configured) return undefined
  let url: URL
  try {
    url = new URL(configured)
  } catch {
    throw new Error(`${label} 不是合法 URL`)
  }
  if (
    !['http:', 'https:'].includes(url.protocol)
    || url.username
    || url.password
    || url.search
    || url.hash
  ) {
    throw new Error(`${label} 必须是无凭证、query 和 fragment 的 HTTP(S) URL`)
  }
  return url.toString().replace(/\/$/, '')
}

export function executorCallbackBaseUrl() {
  const key = 'AGENT_INSIGHT_BENCHMARK_EXECUTOR_CALLBACK_BASE_URL'
  return normalizeUrl(process.env[key], key)
}
