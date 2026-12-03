import { createHash } from 'node:crypto';
import { z } from 'zod';

export class DiagnosisError extends Error {
  constructor(message: string, public status = 422, public code?: string) { super(message); }
}
export const diagnosisRequest = z.object({
  resultIds: z.array(z.string().min(1)).min(1).max(30),
  preview: z.boolean().optional(),
  requestKey: z.string().min(1).max(100).optional(),
  expectedInputHash: z.string().length(64).optional(),
  force: z.boolean().optional(),
  retryOfRunId: z.string().optional(),
});
export const optimizationInputRequest = z.object({
  runId: z.string().min(1), findingIds: z.array(z.string().min(1)).min(1).max(30),
  baseVersion: z.number().int().nonnegative(), expectedContentHash: z.string().length(64),
  skillRelevanceConfirmed: z.literal(true), baselineVerified: z.boolean().optional(),
  constraints: z.string().max(8000).default(''),
});
export function contentHash(value: unknown): string {
  function sort(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sort(x)]));
    return v;
  }
  return createHash('sha256').update(JSON.stringify(sort(value))).digest('hex');
}
export interface DiagnosisSkill {
  name: string; version: number | null; contentHash: string | null; files: Record<string, string> | null;
}
export interface DiagnosisOptimizationFinding {
  id: string; severity: 'high' | 'medium' | 'low'; summary: string; evidence: string; correctionGuidance: string;
}
export interface DiagnosisSnapshot {
  source?: 'trace-report';
  schemaVersion: 1;
  experiment: { id: string; name: string; config: unknown; evaluatorConfigs: unknown; evaluatorIds?: string[] };
  case: { id: string; input: string; referenceOutput: string | null; actualOutput: string };
  execution: { id: string; taskId?: string | null; user?: string | null; framework?: string | null; query?: string | null; model?: string | null; agentName?: string | null };
  attempt: { id: string; attemptNo: number; traceId: string | null } | null;
  results: Array<{ id: string; evaluatorId: string; status: string; verdict: string | null; score: number | null; summary: string | null; points: unknown; evidence: unknown; humanScore: number | null; humanReason: string | null; humanBy?: string | null; humanAt?: string | null; updatedAt: string }>;
  skills: DiagnosisSkill[];
  interactions: unknown[];
  traceHash: string;
}
export function parseStored<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}
