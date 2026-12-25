import { newDatasetCase, csvRows, type DatasetCase } from './dataset-presentation';
import type { ExecutionLimits, Experiment } from '../../api/modules/evaluation/evaluation';

export function triggerDatasetName(skill: string, at: Date, version?: number) {
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = [at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join('-');
  const time = [at.getHours(), at.getMinutes(), at.getSeconds()].map(pad).join(':');
  const suffix = version ? ' · v' + version : '';
  return skill.slice(0, 28 - suffix.length) + suffix + ' · ' + date + ' ' + time;
}

export function executionLimits(limits: ExecutionLimits, skill: {
  active: boolean; trigger?: boolean; supportsSkillSnapshot?: boolean;
}): ExecutionLimits {
  // While resolving a device, a direct link to a pinned Skill still needs valid starting limits.
  if (!skill.trigger && !(skill.supportsSkillSnapshot ?? skill.active)) return limits;
  // Both device modes start with the same valid timeout. Only the pinned mode restricts the maximum.
  const maxTimeoutSeconds = Math.min(limits.maxTimeoutSeconds, 300);
  const preferred = skill.trigger ? 120 : limits.defaultTimeoutSeconds;
  const defaultTimeoutSeconds = Math.min(maxTimeoutSeconds, Math.max(limits.minTimeoutSeconds, preferred));
  if (!skill.active) return { ...limits, defaultTimeoutSeconds };
  return { ...limits, maxTimeoutSeconds, defaultTimeoutSeconds, defaultConcurrency: 1, maxConcurrency: 1 };
}

export function sourceAgent(source?: Pick<Experiment, 'plan' | 'skill' | 'listSummary'>): { name: string; harness?: string } {
  const plan = source?.plan;
  if (!plan || source?.skill?.preset === 'trigger') return { name: '' };
  if (plan.mode === 'benchmark') return { name: plan.agent, harness: plan.platform };
  if (plan.mode === 'device_execute_then_score') {
    return { name: plan.deviceSelection.agent, harness: plan.deviceSelection.platform };
  }
  if (plan.mode === 'execute_then_score') {
    const name = source?.listSummary?.agentName || plan.executionTarget;
    return { name, harness: plan.executionTarget === 'opencode' ? 'opencode' : undefined };
  }
  if (plan.watch && 'allAgents' in plan.watch) return { name: '' };
  const agent = plan.watch ?? plan.comparison ?? plan.sourceAgent;
  return { name: agent?.agentName ?? source?.listSummary?.agentName ?? '', harness: agent?.agentHarness };
}

export const evaluationGroups = ['official', 'outcome', 'quality', 'process', 'reliability', 'safety', 'custom'] as const;
export type EvaluationGroup = typeof evaluationGroups[number];

export function evaluationGroup(key: string, source?: string): EvaluationGroup {
  if (source === 'benchmark') return 'official';
  if (source === 'custom' || /^custom[:-]/.test(key)) return 'custom';
  if (/^preset-(ras-|agent-tool-success-rate)/.test(key)) return 'reliability';
  if (/^preset-(safety|content)-/.test(key)) return 'safety';
  if (/^preset-(agent-task-completion|task-completion|conversation-rules|result-(accuracy|answer|instruction)|text-(exact-match|rouge|entity-f1)|similarity)/.test(key)) return 'outcome';
  if (key.startsWith('preset-agent-') || key.includes('skill-trigger')) return 'process';
  return 'quality';
}

export function confirmationRows(
  cases: readonly { id: string; input: string; expectedOutput: string; values?: Record<string, unknown> }[],
  evidence?: ReadonlyMap<string, { traceId: string; executionSpanId?: string; referenceOutput?: string }>,
) {
  return cases.map(row => {
    const selected = evidence?.get(row.id);
    const turns = row.values?.turns;
    return {
      key: row.id, id: selected ? [selected.traceId, selected.executionSpanId].filter(Boolean).join(':') : row.id,
      input: row.input, reference: selected?.referenceOutput ?? row.expectedOutput,
      turns: Array.isArray(turns) && turns.length ? turns.map(turn => String(turn.input ?? turn)) : [row.input],
    };
  });
}

export const fieldAliases = {
  id: ['id','case_id','caseId','样例号','用例编号','用例ID'],
  input: ['input','query','question','prompt','用户问题','问题','输入'],
  expectedOutput: ['reference_output','expectedOutput','expected_output','ground_truth','expected','参考答案','标准答案','预期输出'],
  output: ['output','actual_output','answer','response','实际输出','回答'],
  context: ['context','contexts','上下文'],
  trajectory: ['trajectory','trace','轨迹'],
  turns: ['turns','多轮对话'],
  should_trigger: ['should_trigger','是否触发'],
};
export type FieldMapping = Partial<Record<keyof typeof fieldAliases, string>>;
export type ImportRow = Record<string, unknown>;

export function importRows(text: string, fileName: string): ImportRow[] {
  const source = text.replace(/^\uFEFF/, '').trim();
  if (/\.csv$/i.test(fileName)) {
    const [header, ...data] = csvRows(source);
    if (!header || !data.length || header.some(key => !key) || new Set(header).size !== header.length ||
      data.some(row => row.length !== header.length)) throw new Error('format');
    return data.map(row => Object.fromEntries(header.map((key, i) => [key, row[i]])));
  }
  const parsed: unknown =
    /\.jsonl$/i.test(fileName) ? source.split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s)) : JSON.parse(source);
  const rows = Array.isArray(parsed) ? parsed : Array.isArray((parsed as ImportRow)?.cases) ? (parsed as {cases: unknown[]}).cases : [parsed];
  if (!rows.length || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('format');
  return rows.map(row => row.values && typeof row.values === 'object' && !Array.isArray(row.values) ? { ...row.values, ...row } : row);
}

export function assetFields(rows: ImportRow[]): FieldMapping {
  const keys = new Set(rows.flatMap(row => Object.keys(row)));
  return Object.fromEntries(Object.entries(fieldAliases).map(([target, candidates]) =>
    [target, candidates.find(key => keys.has(key)) || '']));
}

export function mapCaseFields(rows: ImportRow[], mapping: FieldMapping): DatasetCase[] {
  const keys = Object.values(mapping).filter(Boolean);
  if (new Set(keys).size !== keys.length) throw new Error('duplicate');
  const ids = new Set<string>();
  return rows.map((row, index) => {
    const invalid = (): never => { throw new Error(String(index + 1)); };
    const read = (name: keyof FieldMapping) => mapping[name] && Object.hasOwn(row, mapping[name]) ? row[mapping[name]] : undefined;
    const text = (value: unknown) => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
    const values: ImportRow = row.values && typeof row.values === 'object' && !Array.isArray(row.values) ? { ...row.values as ImportRow } : {};
    for (const key of ['input','reference_output','output','context','turns','trajectory','trace','should_trigger']) delete values[key];
    for (const key of ['available_tools','available_skills','fault_injection_type','submode']) if (Object.hasOwn(row, key)) values[key] = row[key];
    for (const key of ['context','output'] as const) if (read(key) != null) values[key] = read(key);
    if (mapping.should_trigger) {
      const value = text(read('should_trigger')).trim().toLowerCase();
      if (!['true','false','1','0','是','否'].includes(value)) invalid();
      values.should_trigger = ['true','1','是'].includes(value);
    }
    let input = text(read('input'));
    let expectedOutput = text(read('expectedOutput'));
    const conversation = read('turns');
    if (conversation != null && conversation !== '') {
      let turns = conversation;
      if (typeof turns === 'string') {
        try { turns = JSON.parse(turns); } catch { invalid(); }
      }
      if (!Array.isArray(turns) || !turns.length) return invalid();
      const messages = turns.map(t => typeof t === 'string' ? { input: t } : t);
      if (messages.some(m => !m || typeof m.input !== 'string' || !m.input.trim())) invalid();
      const last = messages.length - 1;
      if (expectedOutput && messages[last].expectedOutput === undefined) messages[last] = { ...messages[last], expectedOutput };
      input = messages[0].input;
      expectedOutput = messages[last].expectedOutput ?? '';
      values.turns = messages;
    }
    const id = mapping.id ? text(read('id')).trim() : 'case-' + (index + 1);
    if (!input.trim() || !id || ids.has(id)) invalid();
    ids.add(id);
    return { ...newDatasetCase(), id, input, expectedOutput, values, trajectory: text(read('trajectory')),
      evaluationFocus: text(row.evaluationFocus ?? row.evaluation_focus),
      tags: Array.isArray(row.tags) ? row.tags.filter((s): s is string => typeof s === 'string') : [],
      ...(row.rootCauses !== undefined && { rootCauses: row.rootCauses }),
      ...(row.rootCauseMeta !== undefined && { rootCauseMeta: row.rootCauseMeta }) };
  });
}
