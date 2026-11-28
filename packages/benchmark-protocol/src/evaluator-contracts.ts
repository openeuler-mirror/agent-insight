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

import type { JsonValue } from './contracts'

export type NormalizedBenchmarkPoint = {
  label: string
  value: string | number | boolean | null
  total?: number
  format?: 'plain' | 'percentage' | 'ratio'
  score?: number | null
  evidence?: JsonValue
}

export type NormalizedBenchmarkPrimaryMetric = {
  key: string
  value: boolean | number | null
  aggregation: 'boolean-rate' | 'mean'
}

export type NormalizedBenchmarkResult = {
  status: 'done' | 'failed'
  verdict?: 'pass' | 'warn' | 'fail'
  summary: string
  score: number | null
  primaryMetric?: NormalizedBenchmarkPrimaryMetric
  points: NormalizedBenchmarkPoint[]
  evidence: JsonValue
  nativeMetrics: JsonValue
  errorMessage?: string
}
