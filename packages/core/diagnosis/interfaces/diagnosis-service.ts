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

import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { CaseDiagnosisSnapshot } from './case-diagnosis-service';

export interface DiagnosisAnalyzer<Input, Result> {
  readonly ref: { readonly key: string; readonly version: string };
  readonly requiredEvidence: readonly string[];
  analyze(context: WorkspaceContext, input: Input): Promise<Result>;
}

export type DiagnosisArtifact = Pick<ArtifactRef, 'id' | 'revision' | 'digest'>;

export interface DiagnosisEvidence {
  readonly artifact: DiagnosisArtifact;
  readonly traceId?: string;
}

export interface DiagnosisAnalyzerRef {
  readonly key: string;
  readonly version: string;
}

export interface DiagnosisInput {
  readonly evidence: readonly DiagnosisEvidence[];
  readonly analyzer?: DiagnosisAnalyzerRef;
}

export type DiagnosisModule = 'evaluation' | 'trace' | 'benchmark' | 'report';

export interface DiagnosisModuleProgress {
  readonly module: DiagnosisModule;
  readonly state: 'running' | 'completed' | 'failed';
  readonly updatedAt?: string;
}

export interface DiagnosisSkillBaseline {
  readonly name: string;
  readonly version: number;
  readonly digest?: string;
}

export interface DiagnosisRun {
  readonly id: string;
  readonly createdAt?: string;
  readonly state: 'queued' | 'running' | 'completed' | 'failed';
  readonly analyzer?: DiagnosisAnalyzerRef;
  readonly evidence?: readonly DiagnosisEvidence[];
  readonly report?: DiagnosisArtifact;
  readonly caseSnapshot?: CaseDiagnosisSnapshot;
  readonly progress?: readonly DiagnosisModuleProgress[];
  readonly skills?: readonly DiagnosisSkillBaseline[];
  readonly findings?: readonly {
    readonly code: string;
    readonly explanation: string;
    readonly evidence: readonly DiagnosisEvidence[];
    readonly skill?: DiagnosisSkillBaseline;
  }[];
  readonly failure?: ApiError;
}

export interface DiagnosisSession {
  readonly id: string;
  readonly executionId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DiagnosisSessionSummary extends DiagnosisSession {
  readonly title?: string;
  readonly messageCount?: number;
}

export interface DiagnosisConversation {
  readonly session: DiagnosisSession | null;
  readonly sessions?: readonly DiagnosisSessionSummary[];
  readonly messages: readonly {
    readonly id: string;
    readonly role: 'user' | 'assistant';
    readonly content: string;
    readonly spanIds?: readonly string[];
    readonly createdAt: string;
  }[];
}

export interface DiagnosisConversationSelection {
  readonly sessionId?: string;
  readonly includeHistory?: boolean;
  readonly includeSummaries?: boolean;
}

export interface DiagnosisQuestion {
  readonly executionId: string;
  readonly sessionId?: string;
  readonly message: string;
  readonly spanIds?: readonly string[];
}

export interface DiagnosisAnswer {
  readonly sessionId: string;
  readonly chunks: readonly string[];
}

export interface DiagnosisRunService {
  startRun(context: WorkspaceContext, input: DiagnosisInput, key: string): Promise<{ readonly id: string }>;
  getRun(context: WorkspaceContext, runId: string): Promise<DiagnosisRun>;
}

export interface DiagnosisService extends DiagnosisRunService {
  getConversation(context: WorkspaceContext, executionId: string, selection?: DiagnosisConversationSelection): Promise<DiagnosisConversation>;
  ensureSession(context: WorkspaceContext, executionId: string): Promise<DiagnosisSession>;
  createSession(context: WorkspaceContext, executionId: string, key: string): Promise<DiagnosisSession>;
  ask(context: WorkspaceContext, question: DiagnosisQuestion, key: string): Promise<DiagnosisAnswer>;
}

export interface ScopedDiagnosisService extends DiagnosisService {
  matchesRunId(runId: string): boolean;
  matchesExecutionId(executionId: string): boolean;
}
