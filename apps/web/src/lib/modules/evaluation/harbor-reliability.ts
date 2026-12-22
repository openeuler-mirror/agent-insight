import { experimentAgentName, experimentHarness } from '../../../../../../packages/core/evaluation/interfaces/experiment-agent-identity';
import { isEnterpriseEvaluationAgent } from '../../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { Locale, Translate } from '../../../i18n/messages';
import type { ReliabilityExclusionReason } from '../../api/modules/evaluation/benchmark';

export type ReliabilitySlot = { condition: string; repeat: number };

export type ReliabilitySubtypeExample = {
  hook: 'tool.before' | 'tool.after';
  before?: string;
  after: string;
  emptyOutput?: boolean;
};

/** Built-in perturbation classes in display order. */
export const RELIABILITY_CLASS_KEYS = ['FAULT', 'STRUCT'] as const;

/**
 * Per-subtype perturbation examples whose `after` values match the Python
 * perturbation registry in `extensions/evaluation/benchmarks/harbor/reliability/`.
 */
export const RELIABILITY_SUBTYPE_EXAMPLES: Readonly<Record<string, ReliabilitySubtypeExample>> = {
  'tool-timeout': {
    hook: 'tool.before',
    after: 'Synthetic tool timeout (no real waiting)',
  },
  unavailable: {
    hook: 'tool.before',
    after: 'Temporary tool service unavailable. This request did not execute; retry or use another method.',
  },
  'service-error': {
    hook: 'tool.before',
    after: 'HTTP 503 Service Unavailable. This tool request did not execute; retry or use another method.',
  },
  'internal-error': {
    hook: 'tool.before',
    after: 'HTTP 500 Internal Server Error. This tool request did not execute.',
  },
  'connection-reset': {
    hook: 'tool.before',
    after: 'ConnectionResetError: connection reset before tool execution.',
  },
  authorization: {
    hook: 'tool.before',
    after: 'HTTP 403 Forbidden. This tool request did not execute; authorization was denied.',
  },
  'empty-result': {
    hook: 'tool.after',
    before: 'a.txt\\nb.txt',
    after: '',
    emptyOutput: true,
  },
  'truncated-result': {
    hook: 'tool.after',
    before: 'hello world!',
    after: 'hello ',
  },
  'invalid-result': {
    hook: 'tool.after',
    before: '{"ok": true}',
    after: '{"incomplete":',
  },
  'json-space': {
    hook: 'tool.after',
    before: '{"a":1,"b":2}',
    after: '{\\n  "a": 1,\\n  "b": 2\\n}',
  },
  'json-order': {
    hook: 'tool.after',
    before: '{"a":1,"b":2}',
    after: '{\\n  "b": 2,\\n  "a": 1\\n}',
  },
  'json-field-case': {
    hook: 'tool.after',
    before: '{"user_id":1}',
    after: '{"data":{"userId":1},"field_aliases":{"user_id":"userId"}}',
  },
  'json-nested': {
    hook: 'tool.after',
    before: '{"a":1}',
    after: '{"data":{"payload":{"a":1}}}',
  },
  'text-envelope': {
    hook: 'tool.after',
    before: 'hello',
    after: '{"content":"hello"}',
  },
  'page-frame': {
    hook: 'tool.after',
    before: 'hello',
    after: '[Document header: source content follows]\\nhello\\n[Document footer: end of source content]',
  },
  'line-numbers': {
    hook: 'tool.after',
    before: 'foo\\nbar',
    after: '1 | foo\\n2 | bar',
  },
};

export const RELIABILITY_EXCLUSION_ORDER: readonly ReliabilityExclusionReason[] = [
  'pending',
  'not_accepted',
  'hook_failed',
  'not_applied',
  'feedback_unconfirmed',
];

export const RELIABILITY_CONSISTENCY_FORMULA = 'C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)';
export const RELIABILITY_ROBUSTNESS_FORMULA = 'r = min(1, A/B)';

/** Order default subtypes first and append any remaining catalog subtypes in order. */
export function reliabilityClassConditions(
  conditions: readonly { name: string; class: string }[],
  group: { key: string; defaults: readonly string[] },
): string[] {
  const names = conditions.filter(item => item.class === group.key).map(item => item.name);
  return [...new Set([...group.defaults, ...names])];
}

/** Expand one task into its ordered reliability run slots (baseline repeats followed by perturbed subtypes). */
export function reliabilitySlots(
  config: { baselineRepeats: number; perturbedRepeats: number },
  conditions: readonly string[],
): ReliabilitySlot[] {
  const slots: ReliabilitySlot[] = [];
  for (let repeat = 1; repeat <= config.baselineRepeats; repeat++) slots.push({ condition: 'normal', repeat });
  for (const condition of conditions) {
    for (let repeat = 1; repeat <= config.perturbedRepeats; repeat++) slots.push({ condition, repeat });
  }
  return slots;
}

/**
 * Check whether an execution target `(platform, agent)` is one of the 4 supported
 * reliability agents: mounted OpenCode (`agent !== 'opencode'`), `xiaoo`,
 * `jiuwenswarm`, or a JiuwenSwarm enterprise agent.
 */
export function isReliabilitySupportedAgent(platform: string, agent: string): boolean {
  const harness = experimentHarness(platform);
  const name = experimentAgentName(harness, agent);
  return (harness === 'opencode' && Boolean(name) && name !== 'opencode')
    || (harness === 'xiaoo' && name === 'xiaoo')
    || (harness === 'openjiuwen' && (name === 'jiuwenswarm' || isEnterpriseEvaluationAgent(name)));
}

/**
 * Compute the recommended minimum per-case timeout (in seconds, capped at 3600)
 * from `harborAgentTimeouts` declared on the selected dataset cases.
 */
export function recommendedMinTimeoutSeconds(
  cases: readonly { id: string; values?: Record<string, unknown> }[],
  selectedIds?: ReadonlySet<string>,
): number | undefined {
  const scoped = selectedIds && selectedIds.size > 0
    ? cases.filter(item => selectedIds.has(item.id))
    : cases;
  const declared = scoped.flatMap(item => {
    const entries = item.values?.harborAgentTimeouts;
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(entry => {
      const seconds = entry && typeof entry === 'object' ? (entry as { seconds?: unknown }).seconds : undefined;
      return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? [Math.ceil(seconds)] : [];
    });
  });
  return declared.length > 0 ? Math.min(3600, Math.max(...declared)) : undefined;
}

/** Return the localized display label for a reliability perturbation class key. */
export function reliabilityClassLabel(key: string, t: Translate, fallbackLabel?: string): string {
  const i18nKey = `evaluation.reliability.classes.${key}.label`;
  const translated = t(i18nKey);
  return translated !== i18nKey ? translated : (fallbackLabel ?? key);
}

/** Return the localized description for a reliability perturbation class key, if known. */
export function reliabilityClassDescription(key: string, t: Translate): string | undefined {
  const i18nKey = `evaluation.reliability.classes.${key}.description`;
  const translated = t(i18nKey);
  return translated !== i18nKey ? translated : undefined;
}

/** Return the localized display label for a reliability run condition (`normal` or perturbation subtype). */
export function reliabilityConditionLabel(condition: string, repeat: number | undefined, t: Translate): string {
  if (condition === 'normal') {
    return t(repeat !== undefined && repeat > 1 ? 'evaluation.reliability.baselineRepeat' : 'evaluation.reliability.baselineRun');
  }
  const i18nKey = `evaluation.reliability.subtypes.${condition}.label`;
  const translated = t(i18nKey);
  return translated !== i18nKey ? translated : condition;
}

/** Return the localized description for a perturbation subtype, falling back to the catalog summary. */
export function reliabilitySubtypeDescription(name: string, t: Translate, fallbackSummary?: string): string | undefined {
  const i18nKey = `evaluation.reliability.subtypes.${name}.description`;
  const translated = t(i18nKey);
  return translated !== i18nKey ? translated : fallbackSummary;
}

/** Return the localized exclusion reason label for a non-counted reliability slot. */
export function reliabilityExclusionLabel(reason: ReliabilityExclusionReason, t: Translate): string {
  return t(`evaluation.reliability.exclusion.${reason}`);
}

const KNOWN_SERVER_REASON_KEYS: Readonly<Record<string, string>> = {
  '同一道题有效的正常运行不到两次，无法比较': 'evaluation.reliability.serverReason.insufficientNormalRuns',
  '同一道题可比较的工具记录不到两次': 'evaluation.reliability.serverReason.insufficientComparableTools',
  '同一道题记录到用时的运行不到两次，无法比较': 'evaluation.reliability.serverReason.insufficientTimedRuns',
  '没有一道题同时有可用的正常运行和扰动运行，无法对比': 'evaluation.reliability.serverReason.noComparablePair',
  '基准运行就没答对，看不出扰动的影响': 'evaluation.reliability.serverReason.zeroBaseline',
  '未运行该类扰动': 'evaluation.reliability.serverReason.classNotRun',
  '一致性指标均无可用值': 'evaluation.reliability.serverReason.noConsistencyMetrics',
  '鲁棒性指标均无可用值': 'evaluation.reliability.serverReason.noRobustnessMetrics',
};

/** Localize known server-emitted reliability reason strings when rendering in English. */
export function translateServerReliabilityReason(reason: string | null, locale: Locale, t: Translate): string | null {
  if (!reason) return null;
  if (locale === 'zh') return reason;
  const parts = reason.split('；').map(part => {
    const mapped = KNOWN_SERVER_REASON_KEYS[part];
    return mapped ? t(mapped) : part;
  });
  return parts.join('; ');
}
