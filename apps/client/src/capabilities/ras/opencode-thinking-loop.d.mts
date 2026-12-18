export type LocalLoop = { kind: 'llm_thinking_loop'; count: number; threshold: number; start: number; end: number } &
  ({ level: 'L1'; mode: 'suffix_cycle'; period: number } | { level: 'L2'; mode: 'similar_clauses'; period?: never });

export function createThinkingLoopDetector(config: unknown): (text: string) => LocalLoop | undefined;

export function createReasoningObserver(config: unknown): (event: {
  type: string;
  data: { assistantMessageID?: string; ordinal?: number; delta?: string };
}) => LocalLoop | undefined;
