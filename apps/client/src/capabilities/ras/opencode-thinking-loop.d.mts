export function createThinkingLoopDetector(config: unknown): (text: string) => { kind: string; count: number } | undefined;

export function createReasoningObserver(config: unknown): (event: {
  type: string;
  data: { assistantMessageID?: string; ordinal?: number; delta?: string };
}) => { kind: string; count: number } | undefined;
