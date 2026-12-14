import { extractSkillsWithVersionsFromOpencodeSession } from '@/lib/shared/interaction-utils';
import type { FrameworkAdapter } from './types';

export const autoGenAdapter: FrameworkAdapter = {
  descriptor: { id: 'autogen', label: 'AutoGen', onboard: 'plugin', platform: 'autogen' },
  capabilities: { skills: true, subagentTree: true, skillScope: 'agent-tree' },
  sessionMergeStrategy: 'snapshot-replace',
  extractSkills(normalized) {
    return extractSkillsWithVersionsFromOpencodeSession(
      normalized.map(interaction => ({ responseMessage: interaction })),
    );
  },
};


// Only project the statistics input; stored interactions retain their Agent ownership.
export function autoGenCallStatsInteractions(interactions: unknown[]): unknown[] {
  return interactions.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const item = raw as Record<string, unknown>;
    const modelSpan = item.role === 'subagent' && typeof item.spanId === 'string' && !!item.spanId;
    const row: Record<string, unknown> = { ...item, role: item.trace_synthetic ? 'trace' : modelSpan ? 'assistant' : item.role };
    for (const key of ['tool_calls', 'toolCalls'] as const) {
      if (Array.isArray(item[key])) {
        row[key] = item[key].filter(tool => !tool || typeof tool !== 'object' || !tool.trace_synthetic);
      }
    }
    return row;
  });
}
