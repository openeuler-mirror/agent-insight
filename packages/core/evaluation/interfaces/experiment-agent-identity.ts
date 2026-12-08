export interface ExperimentTraceAgent {
  readonly agentName: string;
  readonly agentHarness?: string;
  readonly traceAgentName?: string;
}

const jiuwenHarnesses = ['openjiuwen', 'jiuwen', 'jiuwenswarm'] as const;
const mctsHarnesses = new Set(['pi-mcts', 'xiao-mcts']);

export function experimentHarness(value?: string): string {
  const harness = value?.trim().toLowerCase() ?? '';
  return jiuwenHarnesses.some(alias => alias === harness) ? 'openjiuwen' : harness === 'unknown' ? '' : harness;
}

export function experimentAgentName(harness: string, name: string): string {
  if (harness === 'xiaoo' && ['defaultagent', 'xiaoo'].includes(name.toLowerCase())) return 'xiaoo';
  if (harness === 'openjiuwen' && name === 'main_agent') return 'jiuwenswarm';
  if (mctsHarnesses.has(harness) && name.toLowerCase() === harness) return 'mcts-coordinator';
  return name;
}

export function experimentAgentKey(harness: string | undefined, name: string): string {
  const normalized = experimentHarness(harness);
  return JSON.stringify([normalized, experimentAgentName(normalized, name)]);
}

export function experimentTraceScope({ agentName, agentHarness, traceAgentName }: ExperimentTraceAgent) {
  if (agentHarness === undefined) return { names: [agentName], harnesses: undefined };
  const harness = experimentHarness(agentHarness);
  const name = experimentAgentName(harness, agentName);
  const names = new Set([name]);
  if (harness === 'xiaoo' && name === 'xiaoo') { names.add('defaultagent'); names.add('xiaoO'); }
  if (harness === 'openjiuwen' && name === 'jiuwenswarm') names.add('main_agent');
  if (mctsHarnesses.has(harness) && name === 'mcts-coordinator') names.add(harness);
  if (traceAgentName) names.add(traceAgentName);
  return { names: [...names], harnesses: harness === 'openjiuwen' ? jiuwenHarnesses : [harness] };
}

export function matchesExperimentTraceAgent(selection: ExperimentTraceAgent, name?: string, framework?: string, platform?: string): boolean {
  const { names, harnesses } = experimentTraceScope(selection);
  const harness = experimentHarness(framework) || experimentHarness(platform);
  return name !== undefined && names.includes(name) && (!harnesses || experimentHarness(selection.agentHarness) === harness);
}
