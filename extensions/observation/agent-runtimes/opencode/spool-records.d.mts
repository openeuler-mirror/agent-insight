import type { OpenCodeRun } from './otlp';

interface SpoolState {
  sessions: ReadonlyMap<string, unknown>;
  sessionParent: ReadonlyMap<string, string>;
  children: ReadonlyMap<string, ReadonlySet<string>>;
}

export function createStateBuilder(): {
  ingest(record: unknown): void;
  finish(): SpoolState;
};
export function listJsonlFiles(directory: string): string[];
export function applyInferenceGatewayRecords(state: SpoolState, directory: string): void;
export function mergeGraph(state: SpoolState, rootSession: string): OpenCodeRun['interactions'];
export function extractTaskChildSessionId(part: unknown): string | undefined;
