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

import type { WorkspaceContext } from '../foundation/common/context/call-context';

export interface DiagnosisAnalyzer<Input, Result> {
  readonly ref: { readonly key: string; readonly version: string };
  readonly requiredEvidence: readonly string[];
  analyze(context: WorkspaceContext, input: Input): Promise<Result>;
}

export interface HistogramBucket {
  /** JSON 存储将 +Inf 上界记作 null。 */
  readonly le: number | null;
  readonly count: number;
}

export interface Histogram {
  readonly buckets: readonly HistogramBucket[];
  readonly sum: number;
  readonly count: number;
}

export interface InfrastructureMetricSample {
  readonly tsMs: number;
  readonly model: string | null;
  readonly gauges: Readonly<Record<string, number>>;
  readonly counters: Readonly<Record<string, number>>;
  readonly histograms: Readonly<Record<string, Histogram>>;
}

export interface HardwareProfile {
  readonly name: string;
  readonly memBandwidthGBs: number;
  readonly memGB?: number;
}

export interface InfrastructureDiagnosisInput {
  /** 采样时间按升序排列，使用相同指标来源的连续窗口。 */
  readonly samples: readonly InfrastructureMetricSample[];
  readonly hardwareProfile?: HardwareProfile;
}

export type Severity = 'critical' | 'warn' | 'healthy' | 'info';
export type Verdict = 'idle' | 'healthy' | 'degraded' | 'critical';
export type FindingClass = 'idle' | 'queue' | 'kv' | 'cache' | 'bandwidth' | 'headroom';

export interface Finding {
  readonly sev: Severity;
  readonly cls: FindingClass;
  readonly title: string;
  readonly evidence: string;
  readonly diagnosis: string;
  readonly remediation: readonly string[];
}

export interface InfrastructureSignals {
  hadLoad: boolean;
  runningPeak: number;
  runningAvg: number;
  waitingPeak: number;
  kvPeakPerc: number;
  preemptRate: number;
  genTokPerS: number;
  promptTokPerS: number;
  prefixHitWindow: number | null;
  prefixHitLifetime: number | null;
  ttftP95: number | null;
  ttftAvg: number | null;
  itlP95: number | null;
  itlAvg: number | null;
  tpotP95: number | null;
  queueP95: number | null;
  queueAvg: number | null;
  prefillP95: number | null;
  prefillAvg: number | null;
  e2eP95: number | null;
  model: string | null;
}

export interface InfrastructureDiagnosisResult {
  verdict: Verdict;
  bottleneck: FindingClass | 'none';
  findings: Finding[];
  inputs: InfrastructureSignals;
}

export interface InfrastructureDiagnosisService {
  analyzeInfrastructure(context: WorkspaceContext, input: InfrastructureDiagnosisInput): Promise<InfrastructureDiagnosisResult>;
}
