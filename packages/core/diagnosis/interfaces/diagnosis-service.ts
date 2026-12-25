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

export interface DiagnosisAnalyzer<Input, Result> {
  readonly ref: { readonly key: string; readonly version: string };
  readonly requiredEvidence: readonly string[];
  analyze(context: WorkspaceContext, input: Input): Promise<Result>;
}

export type DiagnosisArtifact = Pick<ArtifactRef, 'id' | 'revision' | 'digest'> & { readonly sizeBytes?: number };

export interface DiagnosisEvidence {
  readonly kind?: string;
  readonly schema?: import('./diagnosis-plugin-service').DiagnosisSchemaRef;
  readonly role?: 'primary' | 'context';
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

export interface DiagnosisSkillBaseline {
  readonly name: string;
  readonly version: number;
  readonly digest?: string;
}

/** Correlation only; source adapters own business authorization and snapshot creation. */
export interface DiagnosisSourceRef { readonly type: string; readonly id: string }
export interface DiagnosisContextSnapshot {
  readonly schema: import('./diagnosis-plugin-service').DiagnosisSchemaRef;
  readonly value: import('./diagnosis-plugin-service').DiagnosisOptions;
}

export interface DiagnosisRunCapabilities {
  readonly skillOptimization: {
    readonly available: boolean;
    readonly reason?: 'run-incomplete' | 'skill-unrecorded' | 'findings-unlinked';
    readonly eligibleFindings: readonly number[];
  };
  readonly skillVerification?: { readonly executionId: string };
}

export interface DiagnosisRun {
  readonly capabilities?: DiagnosisRunCapabilities;
  readonly protocol?: import('./diagnosis-plugin-service').DiagnosisRunProtocol;
  readonly id: string;
  readonly createdAt?: string;
  readonly state: 'queued' | 'running' | 'completed' | 'failed' | 'stopping' | 'cancelled';
  readonly analyzer?: DiagnosisAnalyzerRef;
  readonly evidence?: readonly DiagnosisEvidence[];
  readonly report?: DiagnosisArtifact;
  readonly source?: DiagnosisSourceRef;
  readonly contexts?: readonly DiagnosisContextSnapshot[];
  readonly skills?: readonly DiagnosisSkillBaseline[];
  readonly findings?: readonly {
    readonly code: string;
    readonly explanation: string;
    /** Keep the reusable fix separate from quotes and case-specific evidence in the report. */
    readonly correctionGuidance?: string;
    readonly evidence: readonly DiagnosisEvidence[];
    readonly skill?: DiagnosisSkillBaseline;
  }[];
  readonly failure?: ApiError;
  readonly canResumeRootCause?: boolean;
  readonly resumedFromRunId?: string;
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

/** Collection scope: protocol tasks belonging to currently registered analyzers. Retired standalone history is not exposed. */
export interface DiagnosisRunQuery {
  executionId?: string;
  limit?: number;
  cursor?: string;
}
export interface DiagnosisRunPage { items: readonly DiagnosisRun[]; nextCursor?: string }
export type DiagnosisTaskSubmission = Omit<import('./diagnosis-plugin-service').DiagnosisPluginSubmission,'evidence'> & {
  evidence?: readonly DiagnosisEvidence[];
};
export interface DiagnosisTaskService extends DiagnosisRunService {
  startRun(context: WorkspaceContext, input: DiagnosisTaskSubmission, key: string): Promise<{ readonly id: string }>;
  listRuns(context: WorkspaceContext, query: DiagnosisRunQuery): Promise<DiagnosisRunPage>;
  stopRun(context: WorkspaceContext, id: string): Promise<DiagnosisRun>;
  resumeRun?(context: WorkspaceContext, id: string, key: string): Promise<{ id: string }>;
  deleteRuns(context: WorkspaceContext, ids: readonly string[]): Promise<{ deletedIds: readonly string[] }>;
  getArtifact(context: WorkspaceContext, id: string, key: string): Promise<unknown>;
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

// The published platform SDK exports the module progress contract here.
export type { DiagnosisModuleProgress } from './trace-diagnosis-run-service';
