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

export const DEMO_SCENARIO = 'coding' as const;
export const DEMO_SKILL_NAME = 'patchCodingAgent' as const;
export const DEMO_ASSETS_VERSION = 'coding-v1' as const;

export const DEMO_STEPS = [
  'access',
  'model',
  'baseline',
  'round1',
  'diagnose',
  'optimize',
  'round2',
  'compare',
] as const;
export type DemoStep = (typeof DEMO_STEPS)[number];

export const DEMO_RUN_STEPS = ['baseline', 'round1', 'round2', 'verify'] as const;
export type DemoRunStep = (typeof DEMO_RUN_STEPS)[number];

export type DemoStepStatus = 'idle' | 'running' | 'awaiting_confirmation' | 'done' | 'failed' | 'skipped';

export interface DemoStepState {
  status: DemoStepStatus;
  runId?: string;
  commandId?: string;
  errorCode?: string;
  errorMessage?: string;
  startedAt?: string;
  completedAt?: string;
  skippedReason?: string;
  invalidatedBy?: DemoStep;
}

export interface DemoState {
  schemaVersion: 1;
  currentStep: DemoStep;
  steps: Partial<Record<DemoStep, DemoStepState>>;
  initialSkillVersion?: number;
  optimizedSkillVersion?: number;
  optimizePublishedVersion?: number;
  diagnosisRunId?: string;
  diagnosisAttemptKey?: string;
  diagnosisForce?: boolean;
  diagnosisExecutionId?: string;
  skillWorkbenchSessionId?: string;
  optimizationRecordId?: string;
}

export interface DemoAcceptanceAssertion {
  id: string;
  status: 'passed' | 'failed';
  symptom?: string;
  detail?: string;
}

export interface DemoAcceptance {
  schemaVersion: number;
  passed: boolean;
  assertions: DemoAcceptanceAssertion[];
  passedCount: number;
  failedCount: number;
  symptomIds: string[];
  regressions: string[];
  durationMs?: number;
  harnessError?: string;
}

export interface DemoRunView {
  id: string;
  step: DemoRunStep;
  version: string;
  skillName: string | null;
  skillVersion: number | null;
  taskId: string | null;
  traceId?: string | null;
  executionId: string | null;
  commandId: string | null;
  status: string;
  acceptance: DemoAcceptance | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface DemoClientView {
  clientId: string;
  hostname: string | null;
  lastSeenAt: string;
  status: string;
  supportsDemo: boolean;
  hasOpenCode: boolean;
  agentVersion: string | null;
}

export interface DemoReadiness {
  access: { ready: boolean; traceCount: number; reason?: string };
  model: { ready: boolean; reason?: string };
  clients: DemoClientView[];
  selectedClientId: string | null;
}

export interface DemoSessionView {
  id: string;
  scenario: string;
  status: string;
  clientId: string | null;
  currentStep: DemoStep;
  state: DemoState;
  baseline: DemoAcceptance | null;
  skillName: string | null;
  createdAt: string;
  updatedAt: string;
  runs: DemoRunView[];
}

export interface DemoComparisonColumn {
  key: 'baseline' | 'v1' | 'v2';
  label: string;
  runId: string | null;
  version: string;
  acceptance: { passed: boolean | null; failedCount: number | null; symptomIds: string[]; regressions: string[] };
  findings: { total: number | null; risk: number | null; cost: number | null; reason?: string };
  usage: { tokens: number | null; cost: number | null; latencyMs: number | null; toolCallErrors: number | null; invalidTokens: number | null; invalidCost: number | null };
  trace: { executionId: string | null; rootCount: number; subagentCount: number };
  note?: string;
}

export interface DemoComparison {
  columns: DemoComparisonColumn[];
  invalidConsumptionRule: string;
}

export interface DemoSkillFileView {
  path: string;
  content: string;
}

export interface DemoSkillVersionView {
  version: number;
  label: string;
  content: string;
  files: DemoSkillFileView[];
  changeLog: string | null;
  createdAt: string | null;
}

export interface DemoSkillComparison {
  skillName: string;
  initialVersion: number | null;
  currentVersion: number | null;
  optimized: boolean;
  publishedVersion: number | null;
  versions: DemoSkillVersionView[];
}

export interface DemoFindingSuggestion {
  id: string;
  impact: string;
  summary: string;
  evidence: string;
  correctionGuidance: string;
}

export interface DemoSuggestionResult {
  findings: DemoFindingSuggestion[];
  reason?: string;
}
