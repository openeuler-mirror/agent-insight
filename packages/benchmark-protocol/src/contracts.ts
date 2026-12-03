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

import { createHash } from 'node:crypto'

import { BenchmarkProtocolError } from './errors'
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue }

export type BenchmarkArtifactContract = {
  name: string
  mediaType: string
  collector: string
  maxBytes: number
}

export type BenchmarkPresentationFormat =
  | 'plain'
  | 'percentage'
  | 'bytes'
  | 'duration-ms'
  | 'date-time'

export type BenchmarkPresentationColumn = {
  path: string
  label: string
  type: 'text' | 'code' | 'number' | 'boolean'
  width?: number
  format?: BenchmarkPresentationFormat
  truncate?: number
  description?: string
}

export type BenchmarkArtifactPresentation = {
  source: 'submission' | 'evidence'
  name?: string
  kind?: string
  label: string
  order: number
}

export type BenchmarkPresentation = {
  execution?: {
    notice?: string
  }
  evaluator?: {
    displayName: string
    description: string
    runMode: string
    outputDescription: string
  }
  caseTable: {
    searchPaths: readonly string[]
    searchPlaceholder?: string
    columns: readonly BenchmarkPresentationColumn[]
  }
  referencePanel?: {
    title: string
    description: string
    columns: readonly BenchmarkPresentationColumn[]
  }
  result?: {
    primaryMetric: {
      path: string
      label: string
      type: 'text' | 'code' | 'number' | 'boolean'
      aggregateLabel?: string
      trueLabel?: string
      falseLabel?: string
      format?: BenchmarkPresentationFormat
      precision?: number
      unit?: string
    }
  }
  artifacts?: readonly BenchmarkArtifactPresentation[]
}

/**
 * Robustness class of a reliability perturbation, as the client catalog declares it (FAULT, STRUCT, …).
 * Validated against the catalog when an evaluation is created, so a new class needs no platform type change.
 */
export type ReliabilityClass = string

/** Reliability configuration frozen when a Harbor reliability evaluation is created. */
export type FrozenReliabilityConfig = {
  catalogVersion: string
  classes: ReliabilityClass[]
  /** Expanded subtypes and the class each belongs to. */
  conditions: Record<string, ReliabilityClass>
  baselineRepeats: number
  perturbedRepeats: number
  perturbTools: string[]
  maxInjections: number
}

/** What one reliability run asks the client for (``benchmark.py --reliability``). */
export type ReliabilityRunRequest = {
  condition: string
  perturbTools: string[]
  maxInjections: number
}

/** Evidence and metric inputs the client returns for one reliability run. */
export type ReliabilityEvidence = {
  contract: string
  condition: string
  strict: boolean
  decided: number
  applied: number
  modelFeedbackConfirmed: number
  providerErrors: number
  failedChecks: { check: string; detail: string }[]
  tools: string[] | null
  complete: boolean
  /** Harbor or its watchdog stopped the agent at the answer deadline. */
  answerTimedOut?: boolean
  agentSeconds: number | null
}

export type BenchmarkRunConfig = {
  executionConcurrency?: number
  platform: string
  agent: string
  model?: string
  timeoutSeconds: number
  reliability?: FrozenReliabilityConfig
}

export type BenchmarkRunContext = {
  runId: string
  experimentId: string
  caseId: string
}

export type AgentTaskEnvelope = {
  schemaVersion: 'agent-task/v1'
  benchmark: { key: string }
  context: BenchmarkRunContext
  task: {
    instruction: string
    benchmarkPayload: JsonValue
  }
  workspace: {
    provider: 'harbor'
    bundle: string
  }
  policy: {
    workspaceWrite: 'allow'
    hiddenDataAccess: 'deny'
    network: 'deny' | 'client-default'
  }
  submission: {
    requiredArtifacts: BenchmarkArtifactContract[]
  }
  agentConfig: Omit<BenchmarkRunConfig, 'reliability'> & {
    nativeAgent?: string
    reliability?: ReliabilityRunRequest & { catalogVersion: string }
  }
}

function normalizeJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(normalizeJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, normalizeJson(item)]),
    )
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new BenchmarkProtocolError('JSON_VALUE_INVALID', 'JSON 数字必须是有限值')
  }
  return value
}

export function canonicalJson(value: JsonValue): string {
  return JSON.stringify(normalizeJson(value))
}

export function fingerprintJson(value: JsonValue): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`
}

export function benchmarkDispatchDigest(input: {
  runId: string
  task: AgentTaskEnvelope
  callbackBaseUrl: string
  timeoutSeconds: number
}): `sha256:${string}` {
  return fingerprintJson(input as unknown as JsonValue)
}
