export function createThinkingLoopDetector(config: unknown): (text: string) => { kind: string; count: number } | undefined;
