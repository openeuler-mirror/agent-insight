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

'use client';

// 新建实验 —— 四步向导（单组形态）：
// ① 实验设计 → ② 关联 Trace（圈选 case）→ ③ 预期答案（可选标注）→ ④ 评估器（硬门控）
// 对照仓库根目录「评测实验-高保真.html」的单组流程。
import { publicTraceId } from '@/lib/trace-reference';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { normalizeConversationTurns } from '@/lib/evaluation-conversation';
import { ChevronDown, Plus, Search, Trash2, X } from 'lucide-react';

import { AppTopBar } from '@/components/shell/AppTopBar';
import { PageContainer } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EvaluatorExecutionSettings } from '@/components/eval/EvaluatorExecutionSettings';
import { buildExecutionConfig, executionDraft, filterEvaluatorCards, type EvaluatorSourceFilter } from '@/lib/evaluators/evaluator-execution-draft';
import type { EvaluatorExecutionCapabilities, EvaluatorExecutionConfig } from '@/lib/evaluators/evaluator-execution-config';
import { RuntimeOptionsFields } from '@/components/eval/RuntimeOptionsFields';
import { RuntimeParameterTemplates } from '@/components/eval/RuntimeParameterTemplates';
import { RuntimeOptionMigration } from '@/components/eval/RuntimeOptionMigration';
import { runtimeOptionsState, initializeRuntimeDraft, readSavedOptions, readSavedDefinition, savedOptionsToInputs, optionsToInputs, summarizeOptions, type RuntimeOptionInputs, type RuntimeDefinition, type RuntimeDraft } from '@/lib/engine/experiment/runtime-options';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TextEvaluatorConfigDialog } from '@/components/eval/TextEvaluatorConfigDialog';
import { RuntimeModelSelect } from '@/components/eval/RuntimeModelSelect';
import { useAuth } from '@/lib/auth/auth-context';
import { apiFetch } from '@/lib/client/api';
import { AssetVersionPicker } from '@/components/eval/AssetVersionPicker';
import { evaluationAssetRequest, type AssetVersionView } from '@/lib/client/evaluation-assets';
import { mergeWizardDatasetVersion, readReusableAssetVersionRefs, validateReusableTraceIds, type WizardDatasetVersionSelection, type WizardAssetVersionRefs } from '@/lib/client/wizard-asset-versions';
import { agentAssetBusinessId } from '@/lib/evaluation-assets/identity';
import { ReliabilityClassPicker, reliabilityConditionLabel, type ReliabilityCatalogView } from '@/components/eval/ReliabilityClassPicker';
import { reliabilityClassConditions, reliabilitySlots } from '@/lib/benchmark/reliability-slots';
import { useExecutionEnvironment, type EnvironmentSelection } from '@/lib/client/use-execution-environment';
import {
  describeMatchResult,
  findBestDatasetInputMatch,
  matchDatasetCases,
  toDatasetCases,
} from '@/lib/engine/experiment/dataset-match';
import {
  DEFAULT_EXPERIMENT_AGENT_TIMEOUT_SECONDS,
  MAX_EXPERIMENT_AGENT_TIMEOUT_SECONDS,
  MIN_EXPERIMENT_AGENT_TIMEOUT_SECONDS,
  isValidExperimentAgentTimeoutSeconds,
} from '@/lib/engine/experiment/constants';
import { canonicalExperimentAgentName, JIUWEN_AGENT_NAME } from '@/lib/engine/experiment/agent-identity';
import { defaultExperimentName, defaultSkillExperimentName } from '@/lib/engine/experiment/experiment-name';
import { presetEvaluators } from '@/lib/evaluators/preset-evaluators';
import { benchmarkEvaluatorCard, benchmarkEvaluatorDatasetLabel } from '@/lib/evaluators/benchmark-evaluator-cards';
import type { EvaluatorCard } from '@/lib/evaluators/custom-evaluator-model';
import { deriveEvaluatorTags, gateEvaluator, getEvaluatorMeta } from '@/lib/evaluators/registry';
import type { EvaluatorCaseContext } from '@/lib/evaluators/evaluator-case-context';
import {
  isConfigurableTextEvaluatorId,
  summarizeEvaluatorRunConfig,
  type ConfigurableTextEvaluatorId,
  type EvaluatorRunConfigMap,
} from '@/lib/evaluators/evaluator-run-config';
import { formatReliabilityFaultTypeFromCaseValues } from '@/lib/reliability/fault-type-display';
import { SKILL_TRIGGER_ANALYZER_EVALUATOR_ID } from '@/lib/skill-workbench/trigger-evaluator';
import type {
  BenchmarkPresentation,
} from '../../../packages/benchmark-protocol/src/contracts';
import {
  benchmarkPresentationText,
  benchmarkPresentationValue,
  truncateBenchmarkText,
} from '@/lib/benchmark/presentation';
import {
  skillExecutionCapabilityIssue,
  isSkillExperimentDatasetEligible,
  filterSkillExperimentEvaluators,
} from '@/lib/skill-workbench/experiment-policy';

interface AgentTargetOption {
  workerId: string;
  host: string;
  hostname: string | null;
  platform: string;
  agent: string;
  models: Array<{ id: string; label: string }>;
  lastSeenAt: string;
  reportedByClient: boolean;
  supportsGenericTrace: boolean;
  supportsMultiTurn?: boolean;
  supportsSkillSnapshot?: boolean;
  supportsTriggerRouting?: boolean;
  supportsFaultInjection: boolean;
  supportsEnvironmentPreparation?: boolean;
  parameterDefinitions?: RuntimeDefinition[];
}

interface AgentOption {
  name: string;
  label?: string;
  traces: number;
  frameworks: string[];
  executable: boolean;
  targets: AgentTargetOption[];
}

function agentFrameworkLabel(frameworks: string[]): string {
  return frameworks.length ? frameworks.filter(framework => framework !== 'harbor').join(' / ') : '未知框架';
}

function executionTargetLabel(target: AgentTargetOption): string {
  return target.platform === 'harbor' ? target.host : `${target.host} · ${target.platform}`;
}

interface TraceItem {
  id: string;
  taskId: string | null;
  query: string | null;
  finalResult: string | null;
  latency: number | null;
  tokens: number | null;
  timestamp: string;
}

interface TraceTagOption {
  id: string;
  name: string;
  kind: 'version' | 'business';
  color: string;
  usageCount: number;
}

interface ReferenceOverride {
  value: string | null;
  source: 'manual' | 'dataset-import';
  sourceDatasetId?: string;
  sourceCaseId?: string;
}

interface SelectedCase {
  executionId: string;
  taskId: string | null;
  input: string;
  datasetInput: string | null;
  actualOutput: string;
  referenceOutput: string | null;
  evaluatorContext: EvaluatorCaseContext | null;
  faultInjectionType?: string | null;
  externalCaseId?: string;
  values?: Record<string, unknown>;
  datasetId?: string;
  datasetCaseId?: string;
  referenceOverride?: ReferenceOverride;
}

interface DatasetOption {
  id: string;
  name: string;
  description?: string;
  datasetKind?: string;
  targetAgent?: string;
  targetSkill?: string;
  tags?: string[];
  fields?: unknown[];
  caseCount?: number;
  readOnly?: boolean;
  shared?: boolean;
  benchmark?: {
    adapterKey: string;
    evaluatorKey: string;
    displayName: string;
    status: string;
    profileKey?: string;
    presentation?: BenchmarkPresentation;
  };
  cases?: Array<{
    id?: string;
    input?: string;
    expectedOutput?: string;
    evaluationFocus?: string;
    turns?: unknown[];
    values?: Record<string, unknown>;
  }>;
}

const normalizeDatasetInput = (value: string | null | undefined) =>
  String(value || '').trim().replace(/\s+/g, ' ');

export type SkillExperimentPreset = 'trigger' | 'use-case' | 'skill-ab';

export interface SkillExperimentContext {
  sessionId?: string;
  skillName: string;
  skillVersion: number;
  preset: SkillExperimentPreset;
  versions: Array<{ id: string; version: number }>;
  optimizationRecordId?: string;
}

interface ExperimentWizardProps {
  embedded?: boolean;
  skillContext?: SkillExperimentContext;
  onBack?: () => void;
  onCreated?: (experimentId: string) => void;
  initialDatasetId?: string;
  reuseFromExperimentId?: string;
}

const SKILL_PRESET_LABELS: Record<SkillExperimentPreset, string> = {
  trigger: '触发分析',
  'use-case': '用例分析',
  'skill-ab': 'A/B 测试',
};

const SKILL_PRESET_EVALUATORS: Record<SkillExperimentPreset, Array<{
  id: string;
  selected: boolean;
}>> = {
  trigger: [
    {
      id: SKILL_TRIGGER_ANALYZER_EVALUATOR_ID,
      selected: true,
    },
  ],
  'use-case': [
    { id: 'preset-agent-task-completion', selected: false },
    { id: 'preset-agent-trace-quality', selected: false },
    { id: 'preset-result-faithfulness', selected: false },
    { id: 'preset-safety-harmfulness', selected: false },
  ],
  'skill-ab': [
    { id: 'preset-agent-task-completion', selected: false },
    { id: 'preset-result-accuracy', selected: false },
    { id: 'preset-agent-trace-quality', selected: false },
    { id: 'preset-safety-harmfulness', selected: false },
  ],
};

function generationCasesFromDataset(dataset: DatasetOption | null): SelectedCase[] {
  return (dataset?.cases || []).map((item, index) => {
    const fault = String(item.values?.fault_injection_type || '').trim();
    const key = String(item.id || `dataset-case-${index}:${item.input || ''}`);
    const match = matchDatasetCases(
      [{ key, input: String(item.input || '') }],
      [{
        input: String(item.input || ''),
        expectedOutput: String(item.expectedOutput || ''),
        values: item.values,
      }],
      true,
    );
    return {
      executionId: key,
      taskId: null,
      input: String(item.input || ''),
      datasetInput: String(item.input || '') || null,
      actualOutput: '',
      referenceOutput: String(item.expectedOutput || '').trim() ? String(item.expectedOutput) : null,
      evaluatorContext: match.contextUpdates[key] || null,
      faultInjectionType: fault || null,
      externalCaseId: typeof item.values?.externalCaseId === 'string'
        ? item.values.externalCaseId
        : undefined,
      values: {
        ...(item.values || {}),
        ...(item.turns !== undefined ? { turns: item.turns } : {}),
        ...(item.evaluationFocus ? { trigger_rationale: item.evaluationFocus } : {}),
        ...(fault ? { fault_injection_type: fault } : {}),
      },
      datasetId: dataset?.id,
      datasetCaseId: item.id,
    };
  });
}

function selectedCaseFromTrace(t: TraceItem, dataset: DatasetOption | null): SelectedCase {
    const base: SelectedCase = {
      executionId: t.id,
      taskId: t.taskId,
      input: t.query || '',
      datasetInput: null,
      actualOutput: t.finalResult || '',
      referenceOutput: null,
      evaluatorContext: null,
    };
    const datasetCase = findBestDatasetInputMatch(base.input, dataset?.cases || []);
    if (!datasetCase) return base;
    const match = matchDatasetCases(
      [{ key: base.executionId, input: base.input }],
      [{
        input: String(datasetCase.input || ''),
        expectedOutput: String(datasetCase.expectedOutput || ''),
        values: datasetCase.values,
      }],
      true,
    );
    const fault = String(datasetCase.values?.fault_injection_type || '').trim();
    return {
      ...base,
      datasetInput: match.datasetInputUpdates?.[base.executionId] || null,
      referenceOutput: String(datasetCase.expectedOutput || '').trim() ? String(datasetCase.expectedOutput) : null,
      evaluatorContext: match.contextUpdates[base.executionId] || null,
      faultInjectionType: fault || null,
      values: {
        ...(datasetCase.values || {}),
        ...(datasetCase.turns !== undefined ? { turns: datasetCase.turns } : {}),
        ...(datasetCase.evaluationFocus ? { trigger_rationale: datasetCase.evaluationFocus } : {}),
      },
      datasetId: dataset?.id,
      datasetCaseId: datasetCase.id,
    };
}

function ConversationRulesPreview({ item }: { item: SelectedCase }) {
  if (item.values?.turns === undefined) return null;
  let turns;
  try { turns = normalizeConversationTurns({ input: item.input, turns: item.values.turns }); }
  catch { return <span className="text-xs text-error">逐轮配置无效，请到评测数据集修正</span>; }
  return <Popover>
    <PopoverTrigger asChild><Button type="button" variant="outline" size="sm" className="mt-1">查看逐轮规则 · {turns.length} 轮</Button></PopoverTrigger>
    <PopoverContent align="start" className="w-[min(90vw,42rem)] max-h-[70vh] overflow-y-auto">
      <div className="mb-3 flex items-center justify-between gap-3">
        <b className="text-sm">逐轮对话与业务规则</b>
        {item.datasetId && <Link href={`/dataset/${encodeURIComponent(item.datasetId)}`} className="text-xs text-primary">到评测数据集修改</Link>}
      </div>
      <p className="mb-3 text-xs text-foreground-muted">这里只读查看选定版本的逐轮规则；本次实验修改最终预期答案，不会改写这些规则。修改规则需在数据集中保存并发布新版本。</p>
      <div className="grid gap-3">{turns.map((turn, index) => {
        const rule = turn.expectation;
        const checks = [
          ...(rule.outputMatch && turn.expectedOutput ? [`输出匹配：${rule.outputMatch === 'exact' ? '精确匹配' : '包含文本'}`] : []),
          ...(rule.contains !== undefined ? [`回复包含：${rule.contains}`] : []),
          ...(rule.pattern ? [`回复正则：${rule.pattern}`] : []),
          ...(rule.expectedSkill ? [`预期使用的 Skill：${rule.expectedSkill}`] : []),
          ...(rule.state ? [`业务状态：${rule.state}`] : []),
          ...rule.requiredTools.map(tool => `必须调用：${tool.name}${tool.arguments ? `；参数：${JSON.stringify(tool.arguments)}` : ''}`),
          ...(rule.forbiddenTools.length ? [`禁止调用：${rule.forbiddenTools.join('、')}`] : []),
          ...(rule.toolOrder.length ? [`工具顺序：${rule.toolOrder.join(' → ')}`] : []),
          ...rule.fields.map(field => `输出字段 ${field.path}：${field.required ? '必填' : '可选'}${field.type ? `，${field.type}` : ''}${Object.hasOwn(field, 'equals') ? `，等于 ${JSON.stringify(field.equals)}` : ''}${field.min !== undefined ? `，最小 ${field.min}` : ''}${field.max !== undefined ? `，最大 ${field.max}` : ''}${field.enum ? `，取值 ${JSON.stringify(field.enum)}` : ''}`),
        ];
        return <section key={turn.id} className="rounded-md border border-border p-3 text-xs">
          <div className="mb-2 flex flex-wrap items-center gap-2"><b>第 {index + 1} 轮</b>{!rule.outputMatch && checks.length > 0 && <span className="text-foreground-muted">历史规则{rule.blocking ? ' · 含业务红线' : ''}</span>}</div>
          <dl className="grid gap-1.5"><dt className="text-foreground-muted">用户输入</dt><dd className="whitespace-pre-wrap break-words">{turn.input}</dd><dt className="text-foreground-muted">预期输出</dt><dd className="whitespace-pre-wrap break-words">{turn.expectedOutput || '未配置'}</dd></dl>
          <div className="mt-2 border-t border-border pt-2">{checks.length ? <ul className="grid list-disc gap-1 pl-4">{checks.map((text, i) => <li key={i} className="whitespace-pre-wrap break-words">{text}</li>)}</ul> : <span className="text-foreground-muted">本轮未配置确定性业务规则</span>}</div>
        </section>;
      })}</div>
    </PopoverContent>
  </Popover>;
}

const STEPS = ['实验设计', 'Trace 来源', '预期答案', '评估器与执行'];
const NEXT_LABELS = ['下一步：Trace 来源 →', '下一步：预期答案 →', '下一步：评估器与执行 →', '🚀 开始实验'];
const RELIABILITY_EVALUATOR_IDS = new Set([
  'preset-ras-reliability-detection-recovery',
]);
const DATASET_KIND_LABELS: Record<string, string> = {
  ideal_output: '结果评测',
  trajectory: '轨迹评测',
  reliability: '可靠性',
  benchmark: 'Benchmark',
};
const PAGE_SIZE = 10;
/** 跨页全选安全上限：避免一次圈选过多 case 拖垮后续评测 */
const SELECT_ALL_CAP = 500;
const MAX_TRACE_TAG_FILTERS = 20;
const TIME_PRESETS = [
  { value: '30m', label: '过去 30 分钟', ms: 30 * 60 * 1000 },
  { value: '1h', label: '过去 1 小时', ms: 60 * 60 * 1000 },
  { value: '6h', label: '过去 6 小时', ms: 6 * 60 * 60 * 1000 },
  { value: '1d', label: '过去 1 天', ms: 24 * 60 * 60 * 1000 },
  { value: '3d', label: '过去 3 天', ms: 3 * 24 * 60 * 60 * 1000 },
  { value: '7d', label: '过去 7 天', ms: 7 * 24 * 60 * 60 * 1000 },
  { value: '14d', label: '过去 14 天', ms: 14 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: '过去 30 天', ms: 30 * 24 * 60 * 60 * 1000 },
  { value: '90d', label: '过去 90 天', ms: 90 * 24 * 60 * 60 * 1000 },
] as const;
type TimePreset = typeof TIME_PRESETS[number]['value'] | 'all' | 'custom';

// ── 高保真样式常量（对照 评测实验-高保真.html） ──
const PANEL: React.CSSProperties = {
  background: 'var(--card-bg)', border: '1px solid var(--card-border)',
  borderRadius: 12, marginBottom: 14, overflow: 'hidden',
};
const PANEL_H: React.CSSProperties = {
  padding: '11px 16px', borderBottom: '1px solid var(--border)',
  display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
};
const PANEL_B: React.CSSProperties = { padding: '13px 15px' };
const CARD_NOTE: React.CSSProperties = {
  background: 'var(--primary-subtle)', border: '1px solid var(--primary-subtle-border)',
  borderRadius: 10, padding: 14,
};
const FIELDLBL: React.CSSProperties = {
  display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--foreground-muted)',
  textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 7,
};
const FIELD_HINT: React.CSSProperties = {
  marginTop: 5, fontSize: 10.5, color: 'var(--foreground-muted)', lineHeight: 1.5,
};
const INPUT: React.CSSProperties = {
  width: '100%', height: 34, padding: '0 10px', fontSize: 13, borderRadius: 8,
  border: '1px solid var(--input-border)', background: 'var(--input-bg)',
  color: 'var(--foreground)', outline: 'none',
};
const TH: React.CSSProperties = {
  textAlign: 'left', fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase',
  letterSpacing: '0.045em', color: 'var(--foreground-muted)', padding: '9px 12px',
  borderBottom: '1px solid var(--border)', background: 'var(--background-secondary)', whiteSpace: 'nowrap',
};
const STICKY_TH: React.CSSProperties = {
  ...TH, position: 'sticky', top: 0, zIndex: 1,
};
const TD: React.CSSProperties = {
  padding: '9px 12px', fontSize: 12.5, color: 'var(--foreground-secondary)',
  borderBottom: '1px solid var(--border)', verticalAlign: 'middle',
};
const BTN: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
  height: 30, padding: '0 14px', borderRadius: 8, fontSize: 12, fontWeight: 600,
  cursor: 'pointer', border: '1px solid transparent', whiteSpace: 'nowrap',
};
const BTN_PRIMARY: React.CSSProperties = { ...BTN, background: 'var(--primary)', color: '#fff' };
const MODAL_OV: React.CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 220,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
};
const MODAL: React.CSSProperties = {
  width: 560, maxWidth: '92vw', maxHeight: '86vh', overflowY: 'auto',
  background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 14,
  padding: '18px 20px', boxShadow: '0 24px 80px rgba(0,0,0,.35)',
};
const BTN_GHOST: React.CSSProperties = {
  ...BTN, background: 'none', color: 'var(--foreground-secondary)', border: 'none',
};
const BTN_OUTLINE_SM: React.CSSProperties = {
  ...BTN, height: 26, padding: '0 9px', fontSize: 11.5,
  background: 'var(--card-bg)', color: 'var(--foreground)', border: '1px solid var(--border-dark)',
};
const CHIP: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 5, height: 20, padding: '0 8px',
  borderRadius: 6, fontSize: 10.5, fontWeight: 600, whiteSpace: 'nowrap',
};
const CHIP_MUT: React.CSSProperties = {
  ...CHIP, background: 'var(--background-secondary)', color: 'var(--foreground-secondary)',
};
const PAGER_BTN: React.CSSProperties = {
  minWidth: 24, height: 24, padding: '0 7px', borderRadius: 6,
  border: '1px solid var(--border)', background: 'var(--card-bg)',
  color: 'var(--foreground-secondary)', fontSize: 11, fontWeight: 600, cursor: 'pointer',
};
const FCHIP: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 12px',
  borderRadius: 20, fontSize: 11.5, fontWeight: 600,
  border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'var(--foreground-secondary)',
};

function AgentTimeoutField({
  value,
  valid,
  preset,
  onChange,
}: {
  value: string;
  valid: boolean;
  preset?: SkillExperimentPreset;
  onChange: (value: string) => void;
}) {
  const hint = preset === 'trigger'
    ? '从路由会话就绪后计时；启动准备另设 120 秒上限。命中目标 Skill 后立即结束；允许范围：30～3600 秒'
    : preset === 'skill-ab'
    ? 'A、B 两侧的每次 Agent 执行分别应用该上限；允许范围：30～3600 秒'
    : '每个 Case 单次 Agent 执行的最长时间；允许范围：30～3600 秒';
  return (
    <div>
      <label style={FIELDLBL}>Agent 单次执行上限（秒）*</label>
      <input
        type="number"
        min={MIN_EXPERIMENT_AGENT_TIMEOUT_SECONDS}
        max={MAX_EXPERIMENT_AGENT_TIMEOUT_SECONDS}
        step={30}
        style={{
          ...INPUT,
          borderColor: valid ? 'var(--input-border)' : 'var(--error)',
        }}
        value={value}
        aria-invalid={!valid}
        onChange={(event) => onChange(event.target.value)}
      />
      <div style={{
        ...FIELD_HINT,
        color: valid ? 'var(--foreground-muted)' : 'var(--error)',
      }}>
        {valid ? hint : '请输入 30～3600 之间的整数'}
      </div>
    </div>
  );
}

function truncate(text: string | null | undefined, max: number): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '—';
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function toLocalDateTimeInput(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function pageNumbers(current: number, total: number): (number | '…')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const wanted = new Set([1, total, current - 1, current, current + 1]);
  const nums = [...wanted].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | '…')[] = [];
  let prev = 0;
  for (const n of nums) {
    if (n - prev > 1) out.push('…');
    out.push(n);
    prev = n;
  }
  return out;
}

function CheckMark({ size = 10 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2} style={{ width: size, height: size }}>
      <path d="m5 13 4 4L19 7" />
    </svg>
  );
}

function Stepper({ step, maxVisited, summaries, onJump, benchmark }: {
  step: number;
  maxVisited: number;
  summaries: string[];
  benchmark: boolean;
  onJump: (s: number) => void;
}) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 6,
      background: 'var(--card-bg)', border: '1px solid var(--card-border)',
      borderRadius: 12, padding: '9px 14px', marginBottom: 16,
    }}>
      {STEPS.map((label, i) => {
        const idx = i + 1;
        const active = idx === step;
        const done = idx < step;
        const reachable = idx <= maxVisited;
        return (
          <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
            <button
              onClick={() => reachable && onJump(idx)}
              disabled={!reachable}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0,
                padding: '4px 8px', borderRadius: 8, border: 'none', textAlign: 'left',
                background: active ? 'var(--primary-subtle)' : 'none',
                cursor: reachable ? 'pointer' : 'default',
              }}
            >
              <span style={{
                width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
                display: 'inline-grid', placeItems: 'center', fontSize: 11, fontWeight: 800,
                background: active ? 'var(--primary)' : done ? 'transparent' : 'var(--background-secondary)',
                border: done ? '1.5px solid var(--primary)' : '1.5px solid transparent',
                color: active ? '#fff' : done ? 'var(--primary)' : 'var(--foreground-muted)',
              }}>
                {done ? <CheckMark size={11} /> : idx}
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
                <span style={{
                  fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap',
                  color: active ? 'var(--primary)' : reachable ? 'var(--foreground)' : 'var(--foreground-muted)',
                }}>
                  {benchmark && idx === 2 ? '配置作答' : label}
                  {idx === 3 && (
                    <span style={{
                      fontSize: 8.5, fontWeight: 700, padding: '1px 5px', borderRadius: 4,
                      background: 'var(--background-secondary)', color: 'var(--foreground-muted)',
                      marginLeft: 4, verticalAlign: 1,
                    }}>
                      可选
                    </span>
                  )}
                </span>
                <span style={{
                  fontSize: 10, color: 'var(--foreground-muted)', whiteSpace: 'nowrap',
                  overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%',
                }}>
                  {summaries[i]}
                </span>
              </span>
            </button>
            {idx < STEPS.length && (
              <span style={{ width: 20, height: 1, flexShrink: 0, background: 'var(--border-dark)' }} />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ExperimentWizard({
  embedded = false,
  skillContext,
  onBack,
  onCreated,
  initialDatasetId = '',
  reuseFromExperimentId = '',
}: ExperimentWizardProps = {}) {
  const router = useRouter();
  const { user, apiKey } = useAuth();
  const skillPreset = skillContext?.preset;
  const versionedFlow = !skillContext;

  const [step, setStep] = useState(1);
  const [maxVisited, setMaxVisited] = useState(1);
  const [advancingTrace, setAdvancingTrace] = useState(false);
  const traceAdvanceRef = useRef(false);
  const agentsRequestIdRef = useRef(0);
  const pendingAgents = useRef<{ user: string; requestId: number; result: Promise<AgentOption[]> } | null>(null);

  // ① 实验设计
  const [experimentName, setName] = useState<string | null>(null);
  const name = experimentName ?? '';

  // 等浏览器挂载后再取本地时间，让服务端和浏览器的首屏一致。
  useEffect(() => {
    if (experimentName !== null) return;
    setName(skillContext
      ? defaultSkillExperimentName(skillContext.skillName, skillContext.preset, skillContext.skillVersion)
      : defaultExperimentName());
  }, [experimentName, skillContext]);
  const [agentName, setAgentName] = useState('');
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [traceGenerationDiagnostics, setTraceGenerationDiagnostics] = useState<Array<{ clientId?: string; host?: string; platform?: string; code: string; message: string }>>([]);
  const agentListWarnings = traceGenerationDiagnostics.filter(item =>
    item.code === 'AGENT_LIST_UNAVAILABLE' || item.code === 'HISTORICAL_TRACE_UNAVAILABLE');
  const agentProbeDiagnostics = traceGenerationDiagnostics.filter(item => !agentListWarnings.includes(item));
  const [wizardDatasets, setWizardDatasets] = useState<DatasetOption[]>([]);
  const [wizardDatasetsLoaded, setWizardDatasetsLoaded] = useState(false);
  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [selectedDatasetDetail, setSelectedDatasetDetail] = useState<DatasetOption | null>(null);
  const [selectedDatasetLoading, setSelectedDatasetLoading] = useState(false);
  const [datasetVersionId, setDatasetVersionId] = useState<string>();
  const [datasetVersionNumber, setDatasetVersionNumber] = useState<number>();
  const [datasetVersionSelection, setDatasetVersionSelection] = useState<WizardDatasetVersionSelection | null>(null);
  const datasetVersionSelectionRef = useRef<WizardDatasetVersionSelection | null>(null);
  const [versionBackendUnsupported, setVersionBackendUnsupported] = useState(false);
  const [datasetVersionStatus, setDatasetVersionStatus] = useState('loading');
  const [versionErrors, setVersionErrors] = useState<Record<string, string>>({});
  const [agentVersionChoice, setAgentVersionChoice] = useState<{ businessId: string; versionId: string } | null>(null);
  const [evaluatorVersionIds, setEvaluatorVersionIds] = useState<Record<string, string>>({});
  const [evaluatorVersionCards, setEvaluatorVersionCards] = useState<Record<string, EvaluatorCard>>({});
  const datasetRequestIdRef = useRef(0);
  const initialConfigLoadedRef = useRef(false);
  const [genModel, setGenModel] = useState('');
  const [executionConcurrencyInput, setExecutionConcurrencyInput] = useState('1');
  const [agentTimeoutInput, setAgentTimeoutInput] = useState(
    String(DEFAULT_EXPERIMENT_AGENT_TIMEOUT_SECONDS),
  );
  const [selectedTargetKey, setSelectedTargetKey] = useState('');
  const [benchmarkTargetDisplay, setBenchmarkTargetDisplay] = useState<{ key: string; label: string } | null>(null);
  const [runtimeDrafts, setRuntimeDrafts] = useState<Record<string, RuntimeDraft>>({});
  const [faultModeLabels, setFaultModeLabels] = useState<Map<string, string>>(() => new Map());

  // ② 关联 Trace
  // 监听模式：开启后本实验绑定该 Agent，其新上报的 trace 自动进来评测（圈选已有 trace 变可选）
  const [watchMode, setWatchMode] = useState(false);
  const [traceMode, setTraceMode] = useState<'existing' | 'generate'>(() => (
    skillPreset === 'trigger' || skillPreset === 'skill-ab' ? 'generate' : 'existing'
  ));
  // 对比模式：type='llm' 时用户选变量维度 + 定义 A/B 两组取值；缺省 'single' 走单组流程
  const [expType, setExpType] = useState<'single' | 'llm'>('single');
  // Harbor 可靠性评测：单组 Benchmark 实验 + 扰动大类；大类与默认小类来自客户端扰动目录。
  const [reliabilityMode, setReliabilityMode] = useState(false);
  const [reliabilityClasses, setReliabilityClasses] = useState<string[]>([]);
  const [reliabilitySubtypes, setReliabilitySubtypes] = useState<Record<string, string[]>>({});
  const [reliabilityCatalog, setReliabilityCatalog] = useState<ReliabilityCatalogView | null>(null);
  const selectedReliabilityConditions = reliabilityCatalog?.classes
    .filter(group => reliabilityClasses.includes(group.key))
    .flatMap(group => reliabilityClassConditions(reliabilityCatalog.conditions, group)
      .filter(name => (reliabilitySubtypes[group.key] ?? group.defaults).includes(name))) ?? [];
  const reliabilityPreviewSlots = reliabilityMode && reliabilityCatalog
    ? reliabilitySlots(reliabilityCatalog.defaults, selectedReliabilityConditions)
    : null;
  const [reliabilityCatalogError, setReliabilityCatalogError] = useState('');
  const [groupAValue, setGroupAValue] = useState('');
  const [groupBValue, setGroupBValue] = useState('');
  const [agentModels, setAgentModels] = useState<string[]>([]);
  const [traces, setTraces] = useState<TraceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [tracesLoading, setTracesLoading] = useState(false);
  const [traceLoadError, setTraceLoadError] = useState('');
  const [selectingAll, setSelectingAll] = useState(false);
  const [selected, setSelected] = useState<Map<string, SelectedCase>>(new Map());
  const [selectedGenerated, setSelectedGenerated] = useState<Map<string, SelectedCase>>(new Map());
  const [benchmarkInstanceSearch, setBenchmarkInstanceSearch] = useState('');
  const [traceSearchDraft, setTraceSearchDraft] = useState('');
  const [traceSearch, setTraceSearch] = useState('');
  const [timePreset, setTimePreset] = useState<TimePreset>('7d');
  const [timePresetAppliedAt, setTimePresetAppliedAt] = useState(() => Date.now());
  const [customTimeOpen, setCustomTimeOpen] = useState(false);
  const [customFromDraft, setCustomFromDraft] = useState(() => toLocalDateTimeInput(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)));
  const [customToDraft, setCustomToDraft] = useState(() => toLocalDateTimeInput(new Date()));
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null);
  const [traceTags, setTraceTags] = useState<TraceTagOption[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<Set<string>>(new Set());
  const traceRequestIdRef = useRef(0);

  // ③ 预期答案
  const [expandedCase, setExpandedCase] = useState<string | null>(null);
  const [draftRef, setDraftRef] = useState('');
  // ③ 与数据集互通：导入（Trace 输入包含数据集输入时回填）/ 存为数据集（标注成果沉淀）
  const [datasets, setDatasets] = useState<DatasetOption[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [datasetName, setDatasetName] = useState('');
  const [datasetBusy, setDatasetBusy] = useState(false);
  const [datasetHint, setDatasetHint] = useState('');

  // ④ 评估器
  const [customEvaluators, setCustomEvaluators] = useState<EvaluatorCard[]>([]);
  const [requestedEvaluators, setRequestedEvaluators] = useState<Set<string>>(new Set());
  const [evaluatorConfigs, setEvaluatorConfigs] = useState<EvaluatorRunConfigMap>({});
  const [evaluatorExecutionDraft, setEvaluatorExecutionDraft] = useState(() => executionDraft());
  const [executionCapabilities, setExecutionCapabilities] = useState<EvaluatorExecutionCapabilities>({});
  const [evaluatorConfigLoaded, setEvaluatorConfigLoaded] = useState(false);
  const [evaluatorLoadError, setEvaluatorLoadError] = useState('');
  const [evaluatorSearch, setEvaluatorSearch] = useState('');
  const [evaluatorSource, setEvaluatorSource] = useState<EvaluatorSourceFilter>('all');
  const [evaluatorPage, setEvaluatorPage] = useState(1);
  const [configuringEvaluatorId, setConfiguringEvaluatorId] = useState<ConfigurableTextEvaluatorId | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [generatingTriggerDataset, setGeneratingTriggerDataset] = useState(false);
  const [savingTriggerDataset, setSavingTriggerDataset] = useState(false);
  const [triggerDatasetExpanded, setTriggerDatasetExpanded] = useState(false);
  const [triggerDatasetDirty, setTriggerDatasetDirty] = useState(false);
  const [versionAEnabled, setVersionAEnabled] = useState(true);
  const [versionBEnabled, setVersionBEnabled] = useState(true);
  const [compareVersion, setCompareVersion] = useState<number | null>(() => (
    skillContext?.versions.find((item) => item.version !== skillContext.skillVersion)?.version ?? null
  ));
  const validAbComparison = !versionBEnabled ? versionAEnabled : compareVersion !== null
    && Boolean(skillContext?.versions.some((item) => item.version === compareVersion))
    && (!versionAEnabled || compareVersion !== skillContext?.skillVersion);

  const selectedDataset = useMemo(
    () => mergeWizardDatasetVersion(selectedDatasetDetail?.id === selectedDatasetId
      ? selectedDatasetDetail
      : wizardDatasets.find((d) => d.id === selectedDatasetId) || null, datasetVersionSelection),
    [selectedDatasetDetail, wizardDatasets, selectedDatasetId, datasetVersionSelection],
  );
  const eligibleWizardDatasets = useMemo(() => wizardDatasets.filter((dataset) => {
    if (dataset.datasetKind === 'benchmark' && dataset.benchmark?.status !== 'ready') return false;
    if (!skillContext) return true;
    if (!skillPreset) return true;
    return isSkillExperimentDatasetEligible(skillPreset, dataset, skillContext.skillName);
  }), [skillContext, skillPreset, wizardDatasets]);
  const datasetPlaceholder = skillPreset === 'skill-ab'
    ? '暂无可用数据集'
    : skillPreset === 'trigger' ? '选择触发分析数据集' : '不选择数据集';
  const wizardDatasetOptions = eligibleWizardDatasets.map((dataset) => ({
    value: dataset.id,
    label: `${dataset.name} · ${DATASET_KIND_LABELS[dataset.datasetKind || ''] || '评测数据集'}（${dataset.cases?.length ?? dataset.caseCount ?? 0}）`,
  }));
  const selectedDatasetLabel = wizardDatasetOptions.find((option) => option.value === selectedDatasetId)?.label
    || datasetPlaceholder;
  const isReliabilityDataset = selectedDataset?.datasetKind === 'reliability';
  const isBenchmarkDataset = selectedDataset?.datasetKind === 'benchmark';
  const reliabilityAvailable = isBenchmarkDataset && selectedDataset?.benchmark?.adapterKey === 'harbor' && !skillContext;
  useEffect(() => {
    if (reliabilityMode && !reliabilityAvailable) setReliabilityMode(false);
  }, [reliabilityAvailable, reliabilityMode]);
  useEffect(() => {
    if (!reliabilityMode || reliabilityCatalog || !user) return;
    let cancelled = false;
    setReliabilityCatalogError('');
    apiFetch(`/api/benchmark/reliability/catalog?user=${encodeURIComponent(user)}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error?.message || '无法读取可靠性扰动目录');
        return data as ReliabilityCatalogView;
      })
      .then((catalog) => {
        if (cancelled) return;
        setReliabilityCatalog(catalog);
        setReliabilitySubtypes(Object.fromEntries(catalog.classes.map(item => [item.key, item.defaults])));
        setReliabilityClasses((current) => (current.length ? current : catalog.classes.map((item) => item.key)));
      })
      .catch((error: unknown) => { if (!cancelled) setReliabilityCatalogError(error instanceof Error ? error.message : String(error)); });
    return () => { cancelled = true; };
  }, [reliabilityCatalog, reliabilityMode, user]);
  const executionConcurrency = Number(executionConcurrencyInput);
  const executionConcurrencyRequired = (traceMode === 'generate' || skillPreset === 'skill-ab') && !isReliabilityDataset;
  const executionConcurrencyValid = Number.isSafeInteger(executionConcurrency) && executionConcurrency >= 1;
  const agentTimeoutSeconds = Number(agentTimeoutInput);
  const agentTimeoutValid = isValidExperimentAgentTimeoutSeconds(agentTimeoutSeconds);
  const agentTimeoutRequired = skillPreset === 'skill-ab'
    || traceMode === 'generate';
  const benchmarkPresentation = selectedDataset?.benchmark?.presentation;
  const benchmarkCaseColumns = benchmarkPresentation?.caseTable.columns || [
    { path: 'input', label: '任务输入', type: 'text' as const },
    { path: 'externalCaseId', label: 'Case', type: 'code' as const },
  ];
  const benchmarkReferencePanel = benchmarkPresentation?.referencePanel || {
    title: `${selectedDataset?.benchmark?.displayName || 'Benchmark'} 评测契约`,
    description: '隐藏评测数据只交给评测服务，不会发送给 Agent。',
    columns: [{ path: 'externalCaseId', label: 'Case', type: 'code' as const }],
  };
  const benchmarkEvaluatorId = selectedDataset?.benchmark?.evaluatorKey
    ? `benchmark:${selectedDataset.benchmark.evaluatorKey}`
    : '';
  // 可靠性评测的界面和提交共用数据集评估器，避免沿用旧实验的额外选择。
  const selectedEvaluators = useMemo(() => {
    if (!reliabilityMode) return requestedEvaluators;
    return new Set(benchmarkEvaluatorId ? [benchmarkEvaluatorId] : []);
  }, [benchmarkEvaluatorId, reliabilityMode, requestedEvaluators]);
  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.name === agentName) || null,
    [agentName, agents],
  );
  const agentLabel = selectedAgent?.frameworks.includes('jiuwenswarm') && selectedAgent.label?.trim()
    ? `${selectedAgent.label.trim()} · ${agentFrameworkLabel(selectedAgent.frameworks)}`
    : isBenchmarkDataset ? selectedAgent?.label : undefined;
  const displayAgentName = agentLabel || agentName;
  const targetOptions = useMemo(
    () => (selectedAgent?.targets || []).filter((target) => {
      if (skillContext && skillExecutionCapabilityIssue(target, skillPreset === 'trigger')) return false;
      if (isBenchmarkDataset) return target.reportedByClient && (!reliabilityMode || target.platform === 'opencode');
      return isReliabilityDataset
        ? target.supportsFaultInjection || (target.supportsEnvironmentPreparation && ['opencode', 'xiaoo'].includes(target.platform))
        : target.supportsGenericTrace;
    }),
    [isBenchmarkDataset, isReliabilityDataset, reliabilityMode, selectedAgent, skillPreset, skillContext],
  );
  const selectedTarget = targetOptions.find(
    (target) => `${target.workerId}::${target.platform}` === selectedTargetKey,
  ) || ((!isBenchmarkDataset || !selectedTargetKey) ? targetOptions[0] : null) || null;
  const benchmarkModelValid = Boolean(selectedTarget?.models.some(model => model.id && model.id === genModel));
  const effectiveTargetKey = selectedTarget
    ? `${selectedTarget.workerId}::${selectedTarget.platform}`
    : isBenchmarkDataset ? selectedTargetKey : '';
  const benchmarkTargetUnavailable = isBenchmarkDataset && Boolean(selectedTargetKey) && !selectedTarget;
  if (isBenchmarkDataset && step === 2 && selectedTarget) {
    const label = executionTargetLabel(selectedTarget);
    if (!selectedTargetKey) setSelectedTargetKey(effectiveTargetKey);
    if (benchmarkTargetDisplay?.key !== effectiveTargetKey || benchmarkTargetDisplay.label !== label) {
      setBenchmarkTargetDisplay({ key: effectiveTargetKey, label });
    }
  }
  const generateAvailable = Boolean(selectedDataset && selectedTarget);
  const agentVersionBusinessId = versionedFlow && !isBenchmarkDataset && traceMode === 'generate' && selectedTarget
    ? agentAssetBusinessId(selectedTarget.platform, selectedTarget.agent) : '';
  const activeAgentVersionId = agentVersionChoice?.businessId === agentVersionBusinessId
    ? agentVersionChoice.versionId : undefined;
  const multiTurnSelected = Array.from((traceMode === 'generate' ? selectedGenerated : selected).values()).some(item => Array.isArray(item.values?.turns) && item.values.turns.length > 1);
  const multiTurnModeError = multiTurnSelected && (traceMode === 'generate' && isReliabilityDataset
    || skillContext && (traceMode === 'generate' || skillPreset === 'skill-ab'))
    ? '此入口暂不支持多轮执行，请使用普通单组实验或已有 Trace 评测。' : '';
  const multiTurnTargetError = multiTurnModeError || (traceMode === 'generate' && multiTurnSelected && !selectedTarget?.supportsMultiTurn
    ? '已选 Case 包含多轮对话。请选择已上报多轮会话能力的 OpenCode v2 执行目标，或改用已有 Trace 评测。' : '');
  const skillTargetRequired = Boolean(skillContext && (traceMode === 'generate' || skillPreset === 'skill-ab'));
  const skillTargetError = skillTargetRequired
    ? (!selectedTarget ? '没有满足当前 Skill 实验能力要求的在线执行目标，请检查客户端状态和能力探测结果。'
      : skillExecutionCapabilityIssue(selectedTarget, skillPreset === 'trigger')?.message || '')
    : '';
  const unavailableSkillTargets = skillContext ? (selectedAgent?.targets || []).flatMap(target => {
    const issue = skillExecutionCapabilityIssue(target, skillPreset === 'trigger');
    return issue ? [{ target, message: issue.message }] : [];
  }) : [];
  const runtimeTargetKey = selectedTarget ? `${selectedTarget.workerId}::${selectedTarget.platform}::${selectedTarget.agent}` : '';
  const runtimeDraft = runtimeDrafts[runtimeTargetKey];
  const runtimeState = runtimeOptionsState(!isBenchmarkDataset && !isReliabilityDataset && traceMode === 'generate' ? selectedTarget : null,
    runtimeDraft?.inputs || {}, runtimeDraft ? runtimeTargetKey : '', runtimeTargetKey, runtimeDraft?.restored, runtimeDraft?.restoredDefinition);
  const updateRuntimeInputs = (inputs: RuntimeOptionInputs) => setRuntimeDrafts(current => ({ ...current, [runtimeTargetKey]: { inputs } }));
  const runtimeDefinition = runtimeState.definition;
  const runtimeParameterEditorVisible = runtimeDefinition?.runtimeKey !== 'opencode';
  if (runtimeState.active && runtimeDefinition && runtimeTargetKey && !runtimeDraft) {
    setRuntimeDrafts(current => initializeRuntimeDraft(current, runtimeTargetKey, runtimeDefinition));
  }
  const generationCases = useMemo(
    () => generationCasesFromDataset(selectedDataset),
    [selectedDataset],
  );
  const filteredGenerationCases = useMemo(() => {
    const query = benchmarkInstanceSearch.trim().toLocaleLowerCase();
    if (!isBenchmarkDataset || !query) return generationCases;
    const compactQuery = query.replace(/[^a-z0-9]+/g, '');
    const searchPaths = benchmarkPresentation?.caseTable.searchPaths || ['externalCaseId'];
    return generationCases.filter((item) => searchPaths.some((path) => {
      const value = benchmarkPresentationText(benchmarkPresentationValue(item, path)).toLocaleLowerCase();
      return value.includes(query)
        || (compactQuery.length > 0 && value.replace(/[^a-z0-9]+/g, '').includes(compactQuery));
    }));
  }, [benchmarkInstanceSearch, benchmarkPresentation, generationCases, isBenchmarkDataset]);
  const environmentSelection: EnvironmentSelection | null = selectedTarget && expType === 'single' && (traceMode === 'generate' || skillPreset === 'skill-ab') ? {
    datasetId: selectedDatasetId || null,
    clientId: selectedTarget.workerId,
    platform: selectedTarget.platform,
    agent: selectedTarget.agent,
    model: genModel,
    ...(runtimeState.agentOptions ? { agentOptions: runtimeState.agentOptions } : {}),
    caseIds: Array.from(traceMode === 'generate' ? selectedGenerated.keys() : selected.keys()).sort(),
    mode: skillPreset === 'skill-ab' ? 'skill-ab' : skillPreset === 'trigger' ? 'trigger' : 'generate',
    timeoutSeconds: agentTimeoutSeconds,
    concurrency: executionConcurrencyRequired ? executionConcurrency : 1,
    ...(reliabilityMode ? { reliability: true } : {}),
  } : null;
  const environment = useExecutionEnvironment(user || '', environmentSelection);
  const environmentBusy = environment.busy || advancingTrace;

  const refreshAgents = useCallback(async (confirmPreparation = false) => {
    if (!user || (traceAdvanceRef.current && !confirmPreparation)) return [];
    const pending = pendingAgents.current;
    if (!confirmPreparation && pending?.user === user && pending.requestId === agentsRequestIdRef.current) {
      return pending.result;
    }
    const requestId = ++agentsRequestIdRef.current;
    const result = (async () => {
      const query = new URLSearchParams({ user });
      const response = await apiFetch(`/api/experiments/agents?${query}`);
      if (!response.ok) throw new Error('Agent 列表刷新失败');
      const data = await response.json();
      const updated: AgentOption[] = Array.isArray(data?.agents) ? data.agents : [];
      if (agentsRequestIdRef.current === requestId) {
        setAgents(updated);
        setTraceGenerationDiagnostics(Array.isArray(data?.traceGenerationDiagnostics) ? data.traceGenerationDiagnostics : []);
      }
      return updated;
    })();
    pendingAgents.current = { user, requestId, result };
    try {
      return await result;
    } catch (error) {
      if (agentsRequestIdRef.current === requestId) {
        setTraceGenerationDiagnostics([{ code: 'AGENT_LIST_UNAVAILABLE', message: 'Agent 列表加载失败，稍后会自动重试。' }]);
      }
      throw error;
    } finally {
      if (pendingAgents.current?.requestId === requestId) pendingAgents.current = null;
    }
  }, [user]);

  useEffect(() => () => { agentsRequestIdRef.current += 1; }, [user]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      refreshAgents().catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refreshAgents]);

  useEffect(() => {
    if (!user || environmentBusy || (step !== 1 && !(step === 2 && traceMode === 'generate'))) return;
    const timer = window.setInterval(() => {
      refreshAgents().catch(() => undefined);
    }, 10_000);
    const handleFocus = () => {
      refreshAgents().catch(() => undefined);
    };
    window.addEventListener('focus', handleFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', handleFocus);
    };
  }, [refreshAgents, step, user, traceMode, environmentBusy]);

  useEffect(() => {
    if (!user) return;
    apiFetch(`/api/user-evaluators?user=${encodeURIComponent(user)}&view=execution-config`)
      .then((r) => { if (!r.ok) throw new Error('评估器配置加载失败，请刷新页面重试'); return r.json(); })
      .then((d) => {
        if (!Array.isArray(d.evaluators) || !d.executionCapabilities) throw new Error('评估器配置加载失败，请刷新页面重试');
        setCustomEvaluators(d.evaluators);
        setExecutionCapabilities(d.executionCapabilities);
        setEvaluatorConfigLoaded(true);
        setEvaluatorLoadError('');
      })
      .catch((error) => { setEvaluatorLoadError(error.message); setEvaluatorConfigLoaded(false); });
    apiFetch(`/api/tags?user=${encodeURIComponent(user)}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setTraceTags(Array.isArray(d) ? d : []))
      .catch(() => setTraceTags([]));
    apiFetch(`/api/agent-datasets?user=${encodeURIComponent(user)}&view=summary`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setWizardDatasets(Array.isArray(d) ? d : []))
      .catch(() => setWizardDatasets([]))
      .finally(() => setWizardDatasetsLoaded(true));
    apiFetch('/api/reliability/fault-modes')
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => {
        const items = Array.isArray(d?.items) ? d.items : [];
        const next = new Map<string, string>();
        for (const item of items) {
          const id = String(item?.id || '').trim();
          if (!id) continue;
          const name = String(item?.name || id).trim() || id;
          const method = String(item?.injectionMethodLabel || item?.injection_method_label || '').trim();
          next.set(id, method ? `${name} · ${method}` : name);
        }
        setFaultModeLabels(next);
      })
      .catch(() => setFaultModeLabels(new Map()));
  }, [user]);

  useEffect(() => {
    if (!skillContext || agentName || agents.length === 0) return;
    const preferred = agents.find((agent) => agent.executable) || agents[0];
    const timer = window.setTimeout(() => setAgentName(preferred?.name || ''), 0);
    return () => window.clearTimeout(timer);
  }, [agentName, agents, skillContext]);

  const handleVersionError = (identity: string, error: Error & { status?: number }) => {
    if (error.status === 501) setVersionBackendUnsupported(true);
    else setVersionErrors(current => ({ ...current, [identity]: error.message }));
  };
  const clearVersionError = (identity: string) => setVersionErrors(current => {
    if (!current[identity]) return current;
    const next = { ...current }; delete next[identity]; return next;
  });
  const applyDatasetVersion = useCallback((view: AssetVersionView) => {
    const next = { businessId: view.head.businessId, versionId: view.selectedVersion.id, content: view.selectedVersion.content };
    const changed = datasetVersionSelectionRef.current?.versionId !== next.versionId;
    datasetVersionSelectionRef.current = next;
    setDatasetVersionSelection(next);
    setDatasetVersionId(next.versionId);
    setDatasetVersionNumber(view.selectedVersion.version);
    setDatasetVersionStatus('ready');
    setVersionErrors(current => { const next = { ...current }; delete next[`dataset:${view.head.businessId}`]; return next; });
    if (!changed) return;
    const versionedDataset = { ...next.content, id: next.businessId } as unknown as DatasetOption;
    const cases = generationCasesFromDataset(versionedDataset);
    setSelectedGenerated(new Map(cases.map(item => [item.executionId, item])));
    setSelected(previous => new Map(Array.from(previous.values()).map(item => [item.executionId, selectedCaseFromTrace({
      id: item.executionId, taskId: item.taskId, query: item.input, finalResult: item.actualOutput,
      latency: null, tokens: null, timestamp: '',
    }, versionedDataset)])));
  }, []);

  const selectWizardDataset = useCallback(async (
    nextId: string,
    traceSource?: 'existing' | 'generate',
    requestedVersionId?: string,
  ): Promise<DatasetOption | null> => {
    const requestId = ++datasetRequestIdRef.current;
    const nextTraceMode = expType === 'llm' ? 'existing' : traceSource ?? (nextId ? 'generate' : 'existing');
    setTraceMode(nextTraceMode);
    if (nextTraceMode === 'generate') setWatchMode(false);
    setSelectedDatasetId(nextId);
    setDatasetVersionId(requestedVersionId);
    setDatasetVersionNumber(undefined);
    setDatasetVersionStatus('loading');
    setDatasetVersionSelection(null);
    datasetVersionSelectionRef.current = null;
    setSelectedDatasetDetail(null);
    setSelected(new Map());
    setSelectedGenerated(new Map());
    setBenchmarkInstanceSearch('');
    setRequestedEvaluators(new Set());
    setTriggerDatasetExpanded(false);
    setTriggerDatasetDirty(false);
    if (!nextId || !user) {
      setSelectedDatasetLoading(false);
      return null;
    }
    setSelectedDatasetLoading(true);
    try {
      const response = await apiFetch(
        `/api/agent-datasets/${encodeURIComponent(nextId)}?user=${encodeURIComponent(user)}&view=items`,
      );
      if (!response.ok) throw new Error('数据集加载失败');
      const detail = await response.json() as DatasetOption;
      if (datasetRequestIdRef.current !== requestId) return null;
      setSelectedDatasetDetail(detail);
      let chosenDataset = detail;
      if (versionedFlow && expType === 'single' && detail.datasetKind !== 'benchmark' && apiKey) {
        try {
          const query = new URLSearchParams({ kind: 'dataset', businessId: nextId, ...(requestedVersionId ? { versionId: requestedVersionId } : {}) });
          const view = await evaluationAssetRequest<AssetVersionView>(apiKey, { query });
          if (datasetRequestIdRef.current !== requestId) return null;
          if (!datasetVersionSelectionRef.current) applyDatasetVersion(view);
          chosenDataset = mergeWizardDatasetVersion(detail, datasetVersionSelectionRef.current)!;
        } catch (error) {
          if (datasetRequestIdRef.current !== requestId) return null;
          if ((error as { status?: number }).status === 501) setVersionBackendUnsupported(true);
          else { setDatasetVersionStatus('error'); throw error; }
        }
      }
      if (chosenDataset.datasetKind !== 'benchmark') {
        const generatedCases = generationCasesFromDataset(chosenDataset);
        setSelectedGenerated(new Map(generatedCases.map((item) => [item.executionId, item])));
      }
      return chosenDataset;
    } catch {
      if (datasetRequestIdRef.current !== requestId) return null;
      setSelectedDatasetDetail(null);
      setSelectedGenerated(new Map());
      return null;
    } finally {
      if (datasetRequestIdRef.current === requestId) setSelectedDatasetLoading(false);
    }
  }, [expType, user, apiKey, applyDatasetVersion, versionedFlow]);

  useEffect(() => {
    if (
      !skillContext
      || skillPreset === 'use-case'
      || (selectedDatasetId && eligibleWizardDatasets.some((dataset) => dataset.id === selectedDatasetId))
    ) return;
    const timer = window.setTimeout(() => void selectWizardDataset(eligibleWizardDatasets[0]?.id || ''), 0);
    return () => window.clearTimeout(timer);
  }, [eligibleWizardDatasets, selectWizardDataset, selectedDatasetId, skillContext, skillPreset]);

  useEffect(() => {
    if (!user || initialConfigLoadedRef.current || !wizardDatasetsLoaded) return;
    const requestedDatasetId = initialDatasetId.trim();
    const reuseFrom = reuseFromExperimentId.trim();
    if (skillContext && !reuseFrom) return;
    if (!requestedDatasetId && !reuseFrom) {
      initialConfigLoadedRef.current = true;
      return;
    }
    initialConfigLoadedRef.current = true;
    const loadInitialConfig = async () => {
      if (!reuseFrom) {
        if (wizardDatasets.some((dataset) => dataset.id === requestedDatasetId)) {
          await selectWizardDataset(requestedDatasetId);
        }
        return;
      }
      const response = await apiFetch(`/api/experiments/${encodeURIComponent(reuseFrom)}?user=${encodeURIComponent(user)}&casePageSize=100`);
      const detail = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(detail?.error || '读取原实验配置失败');
      if (skillContext && (
        detail.scope !== 'skill-workbench'
        || detail.skillName !== skillContext.skillName
        || detail.skillVersion !== skillContext.skillVersion
        || detail.preset !== skillContext.preset
      )) throw new Error('原实验不属于当前 Skill、版本或实验类型');
      const config = detail?.reusableConfig && typeof detail.reusableConfig === 'object'
        ? detail.reusableConfig as Record<string, unknown>
        : {};
      const sourceSnapshot = detail?.configSnapshot && typeof detail.configSnapshot === 'object'
        ? detail.configSnapshot as Record<string, unknown> : {};
      const assetRefs = readReusableAssetVersionRefs(config.assetVersions ?? sourceSnapshot.assetVersions);
      setEvaluatorVersionIds(assetRefs.evaluators || {});
      setAgentVersionChoice(null);
      const restoredConcurrency = detail.executionConcurrency ?? sourceSnapshot.executionConcurrency ?? (sourceSnapshot.runtime as Record<string, unknown> | undefined)?.executionConcurrency ?? (sourceSnapshot.runConfig as Record<string, unknown> | undefined)?.executionConcurrency;
      setExecutionConcurrencyInput(String(restoredConcurrency ?? 1));
      const restoredDatasetId = typeof config.datasetId === 'string' ? config.datasetId : '';
      const restoredTraceSource = skillPreset === 'skill-ab' || config.traceSource === 'generate' ? 'generate' : 'existing';
      const restoredEvaluators = Array.isArray(config.evaluatorIds)
        ? config.evaluatorIds.map(String).filter(Boolean)
        : [];
      const restoredCaseIds = Array.isArray(config.datasetCaseIds)
        ? new Set(config.datasetCaseIds.map(String).filter(Boolean))
        : new Set<string>();
      const restoredTarget = config.executionTarget && typeof config.executionTarget === 'object'
        ? config.executionTarget as Record<string, unknown>
        : {};
      const restoredAgentName = canonicalExperimentAgentName(
        String(restoredTarget.platform || ''),
        typeof config.agentName === 'string' ? config.agentName : '',
      );
      if (!skillContext) {
        setName(defaultExperimentName());
        setExpType(detail.type === 'llm' ? 'llm' : 'single');
        if (detail.type === 'llm' && Array.isArray(detail.groups)) {
          const groups = detail.groups as Array<Record<string, unknown>>;
          setGroupAValue(String(groups.find(group => group.key === 'A')?.variableValue || ''));
          setGroupBValue(String(groups.find(group => group.key === 'B')?.variableValue || ''));
        }
        const frozenAssets = sourceSnapshot.assetVersions && typeof sourceSnapshot.assetVersions === 'object'
          ? sourceSnapshot.assetVersions as Record<string, unknown> : {};
        const evaluatorAssets = frozenAssets.evaluators && typeof frozenAssets.evaluators === 'object'
          ? frozenAssets.evaluators as Record<string, unknown> : {};
        const frozenCards = Object.fromEntries(Object.entries(evaluatorAssets).flatMap(([id, value]) => {
          const definition = value && typeof value === 'object' ? (value as Record<string, unknown>).definition : null;
          return definition && typeof definition === 'object' && (definition as Record<string, unknown>).id === id
            ? [[id, definition as EvaluatorCard]] : [];
        }));
        setEvaluatorVersionCards(frozenCards);
      }
      setAgentName(restoredAgentName);
      setTraceMode(restoredTraceSource);
      setWatchMode(false);
      setRequestedEvaluators(new Set(restoredEvaluators));
      setEvaluatorConfigs(config.evaluatorConfigs && typeof config.evaluatorConfigs === 'object'
        ? config.evaluatorConfigs as EvaluatorRunConfigMap
        : {});
      setEvaluatorExecutionDraft(executionDraft(config.evaluatorExecutionConfig as EvaluatorExecutionConfig | null));
      const workerId = String(restoredTarget.workerId || '');
      const platform = String(restoredTarget.platform || '');
      setSelectedTargetKey(workerId && platform ? `${workerId}::${platform}` : '');
      if (platform && assetRefs.agent) setAgentVersionChoice({ businessId: agentAssetBusinessId(platform, String(restoredTarget.agent || restoredAgentName)), versionId: assetRefs.agent });
      setGenModel(typeof restoredTarget.model === 'string' ? restoredTarget.model : '');
      const savedOptions = readSavedOptions(restoredTarget.agentOptions);
      const savedDefinition = readSavedDefinition(detail.executionParameterDefinition);
      if (savedOptions && workerId && platform) {
        const targetKey = `${workerId}::${platform}::${String(restoredTarget.agent || restoredAgentName)}`;
        setRuntimeDrafts(current => ({ ...current, [targetKey]: { inputs: savedOptionsToInputs(savedOptions), restored: savedOptions, restoredDefinition: savedDefinition } }));
      }
      const runtime = sourceSnapshot.runtime && typeof sourceSnapshot.runtime === 'object'
        ? sourceSnapshot.runtime as Record<string, unknown> : {};
      const restoredTimeoutSeconds = skillContext
        ? Number(runtime.timeoutMs) / 1_000 : Number(restoredTarget.timeoutSeconds);
      if (isValidExperimentAgentTimeoutSeconds(restoredTimeoutSeconds)) {
        setAgentTimeoutInput(String(restoredTimeoutSeconds));
      }
      if (skillPreset === 'skill-ab') {
        const sourceSkillContext = detail.skillContext && typeof detail.skillContext === 'object'
          ? detail.skillContext as Record<string, unknown> : {};
        const versionB = sourceSkillContext.versionB == null ? null : Number(sourceSkillContext.versionB);
        setCompareVersion(versionB !== null && skillContext?.versions.some((item) => item.version === versionB) ? versionB : null);
        setVersionAEnabled(sourceSnapshot.versionAId !== '__NONE__');
        setVersionBEnabled(sourceSnapshot.versionBId !== '__NONE__');
      }
      if (restoredDatasetId && wizardDatasets.some((dataset) => dataset.id === restoredDatasetId)) {
        const restoredDataset = await selectWizardDataset(restoredDatasetId, restoredTraceSource, assetRefs.dataset);
        if (restoredDataset && restoredCaseIds.size > 0) {
          const restoredCases = generationCasesFromDataset(restoredDataset)
            .filter((item) => restoredCaseIds.has(item.executionId));
          if (restoredCases.length > 0) {
            setSelectedGenerated(new Map(restoredCases.map((item) => [item.executionId, item])));
          }
        }
        setRequestedEvaluators(new Set(restoredEvaluators));
      } else if (restoredDatasetId || skillContext && (skillPreset !== 'use-case' || restoredTraceSource !== 'existing')) {
        throw new Error('原实验的评测集已不可用，无法恢复原条件；请明确重新选择数据集。');
      }
      if (restoredTraceSource === 'existing' && detail.type !== 'llm') {
        const cases = Array.isArray(detail.cases) ? [...detail.cases] as Array<Record<string, unknown>> : [];
        const pages = Math.ceil(Number(detail.caseTotal || cases.length) / 100);
        for (let page = 2; page <= pages; page += 1) {
          const nextResponse = await apiFetch(`/api/experiments/${encodeURIComponent(reuseFrom)}?user=${encodeURIComponent(user)}&casePageSize=100&casePage=${page}`);
          if (!nextResponse.ok) throw new Error('读取原实验 Case 失败');
          const nextDetail = await nextResponse.json();
          if (Array.isArray(nextDetail.cases)) cases.push(...nextDetail.cases);
        }
        const restoredCases = cases.filter((item) => typeof item.executionId === 'string' && item.executionId);
        if (!restoredCases.length) throw new Error('原实验没有可复用的已有 Trace');
        await validateReusableTraceIds(restoredCases.map(item => String(item.executionId)), async executionId => {
          const query = new URLSearchParams({ user, search: executionId, pageSize: '100' });
          const response = await apiFetch(`/api/experiments/traces?${query.toString()}`, { headers: apiKey ? { 'x-witty-api-key': apiKey } : {} });
          if (!response.ok) throw new Error(`校验原实验 Trace ${executionId} 失败，请稍后重试`);
          const data = await response.json();
          return Array.isArray(data.items) ? data.items : [];
        });
        setSelected(new Map(restoredCases.map((item) => [String(item.executionId), {
          executionId: String(item.executionId),
          taskId: typeof item.taskId === 'string' ? item.taskId : null,
          input: String(item.input || ''),
          datasetInput: typeof item.datasetInput === 'string' ? item.datasetInput : null,
          actualOutput: String(item.actualOutput || ''),
          referenceOutput: typeof item.referenceOutput === 'string' ? item.referenceOutput : null,
          evaluatorContext: item.evaluatorContext && typeof item.evaluatorContext === 'object'
            ? item.evaluatorContext as EvaluatorCaseContext : null,
          values: item.caseValues && typeof item.caseValues === 'object'
            ? item.caseValues as Record<string, unknown> : undefined,
          datasetId: typeof item.datasetId === 'string' ? item.datasetId : undefined,
          datasetCaseId: typeof item.datasetCaseId === 'string' ? item.datasetCaseId : undefined,
          ...(() => {
            const metadata = item.caseValues && typeof item.caseValues === 'object'
              ? (item.caseValues as Record<string, unknown>).__agentInsightReferenceOverride : null;
            if (!metadata || typeof metadata !== 'object') return {};
            const source = metadata as Record<string, unknown>;
            if (source.source !== 'manual' && source.source !== 'dataset-import') return {};
            return { referenceOverride: { value: typeof item.referenceOutput === 'string' ? item.referenceOutput : null,
              source: source.source,
              ...(typeof source.sourceDatasetId === 'string' ? { sourceDatasetId: source.sourceDatasetId } : {}),
              ...(typeof source.sourceCaseId === 'string' ? { sourceCaseId: source.sourceCaseId } : {}),
            } as ReferenceOverride };
          })(),
        }])));
      }
    };
    void loadInitialConfig().catch((error) => {
      setSubmitError(error instanceof Error ? error.message : '读取原实验配置失败');
    });
  }, [initialDatasetId, reuseFromExperimentId, selectWizardDataset, skillContext, skillPreset, user, apiKey, wizardDatasets, wizardDatasetsLoaded]);

  useEffect(() => {
    if (!isBenchmarkDataset || !benchmarkEvaluatorId) return;
    const timer = window.setTimeout(() => {
      setExpType('single');
      setTraceMode('generate');
      setWatchMode(false);
      setSelected(new Map());
      setRequestedEvaluators((current) => {
        const next = new Set<string>([benchmarkEvaluatorId]);
        for (const id of current) {
          if (id.startsWith('benchmark:')) continue;
          const card = [...presetEvaluators, ...customEvaluators].find((item) => item.id === id);
          if (card && !getEvaluatorMeta(card).requires.includes('reference')) next.add(id);
        }
        return next;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [benchmarkEvaluatorId, customEvaluators, isBenchmarkDataset]);

  const generateTriggerDataset = async () => {
    if (!user || !skillContext || skillPreset !== 'trigger' || generatingTriggerDataset) return;
    setGeneratingTriggerDataset(true);
    setSubmitError('');
    try {
      const response = await apiFetch(`/api/skill-workbench/skills/${encodeURIComponent(skillContext.skillName)}/trigger-datasets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '生成触发分析数据集失败');
      const dataset = result.dataset as DatasetOption;
      setWizardDatasets((current) => [dataset, ...current.filter((item) => item.id !== dataset.id)]);
      await selectWizardDataset(dataset.id);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : '生成触发分析数据集失败');
    } finally {
      setGeneratingTriggerDataset(false);
    }
  };

  const updateTriggerDatasetCase = (caseId: string, patch: { input?: string; shouldTrigger?: boolean }) => {
    setSelectedDatasetDetail((current) => {
      if (!current) return current;
      const next = {
        ...current,
        cases: (current.cases || []).map((item, index) => {
          const itemId = String(item.id || `dataset-case-${index}:${item.input || ''}`);
          if (itemId !== caseId) return item;
          const shouldTrigger = patch.shouldTrigger ?? Boolean(item.values?.should_trigger);
          return {
            ...item,
            input: patch.input ?? item.input,
            expectedOutput: shouldTrigger ? 'Skill should trigger' : 'Skill should not trigger',
            values: { ...(item.values || {}), should_trigger: shouldTrigger },
          };
        }),
      };
      const generatedCases = generationCasesFromDataset(next);
      setSelectedGenerated(new Map(generatedCases.map((item) => [item.executionId, item])));
      setTriggerDatasetDirty(true);
      return next;
    });
  };

  const deleteTriggerDatasetCase = (caseId: string) => {
    setSelectedDatasetDetail((current) => {
      if (!current) return current;
      const next = {
        ...current,
        cases: (current.cases || []).filter((item, index) => (
          String(item.id || `dataset-case-${index}:${item.input || ''}`) !== caseId
        )),
      };
      const generatedCases = generationCasesFromDataset(next);
      setSelectedGenerated(new Map(generatedCases.map((item) => [item.executionId, item])));
      setTriggerDatasetDirty(true);
      return next;
    });
  };

  const addTriggerDatasetCase = () => {
    const id = `trigger-case-${Date.now()}`;
    setSelectedDatasetDetail((current) => {
      if (!current) return current;
      const next = {
        ...current,
        cases: [
          ...(current.cases || []),
          { id, input: '', expectedOutput: 'Skill should trigger', values: { should_trigger: true } },
        ],
      };
      const generatedCases = generationCasesFromDataset(next);
      setSelectedGenerated(new Map(generatedCases.map((item) => [item.executionId, item])));
      setTriggerDatasetDirty(true);
      return next;
    });
  };

  const saveTriggerDataset = async () => {
    if (!user || !selectedDatasetDetail || savingTriggerDataset) return;
    const cases = selectedDatasetDetail.cases || [];
    if (cases.length === 0 || cases.some((item) => !String(item.input || '').trim())) {
      setSubmitError('触发分析用例的输入不能为空');
      return;
    }
    const labels = cases.map((item) => Boolean(item.values?.should_trigger));
    if (!labels.includes(true) || !labels.includes(false)) {
      setSubmitError('触发分析数据集必须同时包含应触发与不应触发用例');
      return;
    }
    setSavingTriggerDataset(true);
    setSubmitError('');
    try {
      const response = await apiFetch('/api/agent-datasets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...selectedDatasetDetail, user, id: selectedDatasetDetail.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '保存触发分析数据集失败');
      setSelectedDatasetDetail(result.dataset as DatasetOption);
      setTriggerDatasetDirty(false);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : '保存触发分析数据集失败');
    } finally {
      setSavingTriggerDataset(false);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setTraceSearch(traceSearchDraft.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [traceSearchDraft]);

  // 对比模式：选定 Agent 后查该 Agent 已有模型取值供 A/B 输入框自动补全
  useEffect(() => {
    if (!user || !agentName || expType !== 'llm') return;
    let cancelled = false;
    apiFetch(`/api/experiments/traces?agent=${encodeURIComponent(agentName)}&user=${encodeURIComponent(user)}&pageSize=100`)
      .then((r) => r.ok ? r.json() : { items: [] })
      .then((d: { items?: Array<{ model?: string | null }> }) => {
        const models = Array.from(new Set((d?.items ?? [])
          .map((t) => t.model)
          .filter((m): m is string => typeof m === 'string' && m !== '')));
        if (!cancelled) setAgentModels(models);
      })
      .catch(() => {
        if (!cancelled) setAgentModels([]);
      });
    return () => { cancelled = true; };
  }, [user, agentName, expType]);

  const appendTraceFilters = useCallback((params: URLSearchParams) => {
    if (traceSearch) params.set('search', traceSearch);
    if (timePreset === 'custom' && customRange) {
      params.set('from', customRange.from);
      params.set('to', customRange.to);
    } else {
      const preset = TIME_PRESETS.find((item) => item.value === timePreset);
      if (preset) params.set('from', new Date(timePresetAppliedAt - preset.ms).toISOString());
    }
    if (selectedTagIds.size > 0) params.set('tagIds', Array.from(selectedTagIds).join(','));
  }, [customRange, selectedTagIds, timePreset, timePresetAppliedAt, traceSearch]);

  const traceQuery = useCallback((p: number, pageSize: number) => {
    const params = new URLSearchParams({
      user: user || '',
      agent: agentName,
      page: String(p),
      pageSize: String(pageSize),
    });
    appendTraceFilters(params);
    return `/api/experiments/traces?${params.toString()}`;
  }, [agentName, appendTraceFilters, user]);

  const loadTraces = useCallback(async (p: number) => {
    if (!user || !agentName) return;
    const requestId = ++traceRequestIdRef.current;
    setTracesLoading(true);
    setTraceLoadError('');
    try {
      const res = await apiFetch(traceQuery(p, PAGE_SIZE));
      const data = await res.json();
      if (traceRequestIdRef.current !== requestId) return;
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : '加载 Trace 失败，请稍后重试');
      setTraces(Array.isArray(data?.items) ? data.items : []);
      setTotal(Number(data?.total) || 0);
      setPage(p);
    } catch (error) {
      if (traceRequestIdRef.current !== requestId) return;
      setTraces([]);
      setTotal(0);
      setTraceLoadError(error instanceof Error ? error.message : '加载 Trace 失败，请稍后重试');
    } finally {
      if (traceRequestIdRef.current === requestId) setTracesLoading(false);
    }
  }, [agentName, traceQuery, user]);

  useEffect(() => {
    if (step !== 2 || traceMode !== 'existing') return;
    const timer = window.setTimeout(() => void loadTraces(1), 0);
    return () => {
      window.clearTimeout(timer);
      traceRequestIdRef.current += 1;
    };
  }, [loadTraces, step, traceMode]);

  const goTo = (s: number) => {
    if (environmentBusy || traceAdvanceRef.current) return;
    if (s > 2 && step < 3) {
      if (step !== 2 || !step2Valid) return;
      void advanceFromTrace();
      return;
    }
    setStep(s);
    setMaxVisited((m) => Math.max(m, s));
  };

  // 全选：表头复选框控当前页；总数超过一页时另给「选择全部 N 条」跨页入口
  const toSelectedCase = (t: TraceItem): SelectedCase => selectedCaseFromTrace(t, selectedDataset);

  const pageAllSelected = traces.length > 0 && traces.every((t) => selected.has(t.id));
  const pageSomeSelected = traces.some((t) => selected.has(t.id));
  const timeLabel = timePreset === 'custom'
    ? '自定义时间'
    : timePreset === 'all'
      ? '全部时间'
      : TIME_PRESETS.find((item) => item.value === timePreset)?.label || '时间';
  const hasActiveTraceFilters = !!traceSearch || timePreset !== 'all' || selectedTagIds.size > 0;
  const emptyTraceMessage = hasActiveTraceFilters ? '没有符合当前筛选条件的 Trace' : '该 Agent 暂无 Trace';
  const versionTags = traceTags.filter((tag) => tag.kind === 'version');
  const businessTags = traceTags.filter((tag) => tag.kind === 'business');
  const selectedTraceTags = traceTags.filter((tag) => selectedTagIds.has(tag.id));
  const tagFilterLabel = selectedTraceTags.length > 0
    ? `用户标签：${selectedTraceTags[0].name}${selectedTraceTags.length > 1 ? ` +${selectedTraceTags.length - 1}` : ''}`
    : '用户标签';
  const customFromDate = new Date(customFromDraft);
  const customToDate = new Date(customToDraft);
  const customRangeValid = !Number.isNaN(customFromDate.getTime())
    && !Number.isNaN(customToDate.getTime())
    && customFromDate <= customToDate;

  const toggleTagFilter = (tagId: string) => {
    setSelectedTagIds((prev) => {
      const next = new Set(prev);
      if (next.has(tagId)) next.delete(tagId);
      else if (next.size < MAX_TRACE_TAG_FILTERS) next.add(tagId);
      return next;
    });
  };

  const resetTraceFilters = () => {
    setTraceSearchDraft('');
    setTraceSearch('');
    setTimePreset('all');
    setTimePresetAppliedAt(Date.now());
    setCustomRange(null);
    setSelectedTagIds(new Set());
  };

  const applyCustomRange = () => {
    if (!customRangeValid) return;
    setCustomRange({ from: customFromDate.toISOString(), to: customToDate.toISOString() });
    setTimePreset('custom');
    setCustomTimeOpen(false);
  };

  const togglePageAll = () => {
    setSelected((prev) => {
      const next = new Map(prev);
      // 当前页已全选 → 取消当前页；否则补齐当前页（不动其它页已选项）
      if (pageAllSelected) traces.forEach((t) => next.delete(t.id));
      else traces.forEach((t) => { if (!next.has(t.id)) next.set(t.id, toSelectedCase(t)); });
      return next;
    });
  };

  const selectAllPages = async () => {
    if (!user || !agentName) return;
    const requestId = traceRequestIdRef.current;
    setSelectingAll(true);
    setTraceLoadError('');
    try {
      // API 单页上限 100（服务端保护），分批拉到 SELECT_ALL_CAP 为止
      const target = Math.min(total, SELECT_ALL_CAP);
      const batch = 100;
      const all: TraceItem[] = [];
      for (let p = 1; all.length < target; p++) {
        const res = await apiFetch(traceQuery(p, batch));
        const data = await res.json();
        if (traceRequestIdRef.current !== requestId) return;
        if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : '选择全部 Trace 失败，请稍后重试');
        const items: TraceItem[] = Array.isArray(data.items) ? data.items : [];
        if (!items.length) break;
        all.push(...items);
        if (items.length < batch) break;
      }
      setSelected((prev) => {
        const next = new Map(prev);
        all.slice(0, target).forEach((t) => { if (!next.has(t.id)) next.set(t.id, toSelectedCase(t)); });
        return next;
      });
    } catch (error) {
      if (traceRequestIdRef.current === requestId) {
        setTraceLoadError(error instanceof Error ? error.message : '选择全部 Trace 失败，请稍后重试');
      }
    } finally {
      setSelectingAll(false);
    }
  };

  const toggleTrace = (t: TraceItem) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(t.id)) {
        next.delete(t.id);
      } else {
        next.set(t.id, toSelectedCase(t));
      }
      return next;
    });
  };

  const removeSelectedTrace = (executionId: string) => {
    setSelected((prev) => {
      const next = new Map(prev);
      next.delete(executionId);
      return next;
    });
  };

  const selectedList = useMemo(
    () => Array.from((traceMode === 'generate' ? selectedGenerated : selected).values()),
    [selected, selectedGenerated, traceMode],
  );
  const benchmarkPreviewRows = step === 3 && isBenchmarkDataset
    ? selectedList.flatMap(item => (reliabilityPreviewSlots ?? [null]).map(slot => ({ item, slot })))
    : [];
  const annotated = selectedList.filter((c) => !!c.referenceOutput).length;
  const capabilityCatalogAnnotated = selectedList.filter((c) => c.evaluatorContext !== null).length;
  const persistable = selectedList.filter((c) => c.datasetInput || c.referenceOutput || c.evaluatorContext).length;

  const originalVersionCase = (item: SelectedCase) => versionedFlow && datasetVersionSelection
    && item.datasetId === selectedDatasetId
    ? selectedDataset?.cases?.find(row => row.id === item.datasetCaseId) : undefined;
  const referenceOverrideFor = (item: SelectedCase): ReferenceOverride | undefined => {
    const baseline = originalVersionCase(item);
    if (!baseline || String(item.referenceOutput ?? '') === String(baseline.expectedOutput ?? '')) return undefined;
    return { ...(item.referenceOverride || { source: 'manual' as const }), value: item.referenceOutput };
  };
  const referenceOverrideNotice = (item: SelectedCase) => {
    const override = referenceOverrideFor(item), baseline = originalVersionCase(item);
    if (!override || !baseline) return null;
    return <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-foreground-secondary">
      <span>覆盖评测集 v{datasetVersionNumber ?? '—'} 原答案（仅本次实验）</span>
      <Popover><PopoverTrigger asChild><Button type="button" variant="ghost" size="sm">查看原答案</Button></PopoverTrigger><PopoverContent align="start" className="w-[min(90vw,32rem)] max-h-[60vh] overflow-y-auto"><b className="text-xs">评测集 v{datasetVersionNumber ?? '—'} 原答案</b><p className="mt-2 whitespace-pre-wrap break-words text-xs">{baseline.expectedOutput || '原答案为空'}</p></PopoverContent></Popover>
    </div>;
  };

  const setReference = (executionId: string, value: string | null) => {
    setSelected((prev) => {
      const next = new Map(prev);
      const c = next.get(executionId);
      if (c) {
        const referenceOutput = value && value.trim() ? value : null;
        next.set(executionId, { ...c, referenceOutput, referenceOverride: { value: referenceOutput, source: 'manual' } });
      }
      return next;
    });
  };

  // ③ 从数据集导入：Trace 输入包含数据集输入时回填，已标注的默认跳过（保护人工标注）
  // 这里不能带 view=reference：该投影只回 id/input/expectedOutput/evaluationFocus/tags，不含
  // case.values，会让 matchDatasetCases 的 Tool/Skill 目录那一路恒匹配 0 条（expectedOutput 在
  // 投影里，故预期答案仍能匹配，表现为「数据集匹配上了却仍提示未提供 available_tools」）。
  // 完整视图走 recordFromDbRow → normalizeCases，保留 values；列表的 caseCount 缺失时已有
  // cases.length 兜底。
  const openImport = () => {
    setDatasetHint('');
    setImportOpen(true);
    if (versionedFlow && datasetVersionSelection) setDatasetHint('已固定版本的 Case 只导入本次答案，逐轮与 Tool/Skill 配置沿用所选版本。');
    if (!user) return;
    apiFetch(`/api/agent-datasets?user=${encodeURIComponent(user)}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setDatasets(Array.isArray(d) ? d : []))
      .catch(() => setDatasets([]));
  };

  const importFromDataset = (ds: DatasetOption) => {
    try {
      const result = matchDatasetCases(
        selectedList.map((c) => ({
          key: c.executionId,
          input: c.input,
          referenceOutput: originalVersionCase(c) && !referenceOverrideFor(c) ? null : c.referenceOutput,
          evaluatorContext: c.evaluatorContext,
        })),
        (ds.cases ?? []).map((x) => ({
          input: String(x.input ?? ''),
          expectedOutput: String(x.expectedOutput ?? ''),
          values: x.values,
        })),
      );
      setSelected((prev) => {
        const next = new Map(prev);
        for (const [key, ref] of Object.entries(result.updates)) {
          const c = next.get(key);
          if (c) next.set(key, { ...c, referenceOutput: ref });
        }
        for (const [key, evaluatorContext] of Object.entries(result.contextUpdates)) {
          const c = next.get(key);
          if (c && !originalVersionCase(c)) next.set(key, { ...c, evaluatorContext });
        }
        for (const [key, datasetInput] of Object.entries(result.datasetInputUpdates || {})) {
          const c = next.get(key);
          if (c && !originalVersionCase(c)) next.set(key, { ...c, datasetInput });
        }
        for (const [key, c] of next) {
          const datasetCase = findBestDatasetInputMatch(c.input, ds.cases || []);
          const referenceOutput = result.updates[key] ?? c.referenceOutput;
          if (
            datasetCase?.id
            && normalizeDatasetInput(referenceOutput) === normalizeDatasetInput(datasetCase.expectedOutput)
          ) {
            if (originalVersionCase(c)) {
              if (Object.hasOwn(result.updates, key)) {
                const importedAnswer = String(datasetCase.expectedOutput || '');
                next.set(key, { ...c, referenceOutput: importedAnswer, referenceOverride: { value: importedAnswer, source: 'dataset-import', sourceDatasetId: ds.id, sourceCaseId: datasetCase.id } });
              }
            } else {
              next.set(key, { ...c, referenceOutput, datasetId: ds.id, datasetCaseId: datasetCase.id });
            }
          }
        }
        return next;
      });
      setDatasetHint(describeMatchResult(result));
      if ((result.datasetInputMatched ?? 0) > 0 || result.matched > 0 || result.contextMatched > 0) {
        setTimeout(() => setImportOpen(false), 900);
      }
    } catch (error) {
      setDatasetHint(`导入失败：${error instanceof Error ? error.message : 'Tool/Skill 目录无法解析'}`);
    }
  };

  // ③ 存为数据集：已标注的 case 沉淀为评测数据集（数据集是实验副产品）
  const saveAsDataset = async () => {
    const cases = toDatasetCases(selectedList);
    if (!cases.length || !user) return;
    setDatasetBusy(true);
    setDatasetHint('');
    try {
      const res = await apiFetch('/api/agent-datasets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user,
          name: datasetName.trim() || `${name.trim() || '实验'}-预期答案`,
          description: `由实验「${name.trim() || '未命名'}」的预期答案标注沉淀`,
          targetAgent: agentName,
          datasetKind: 'ideal_output',
          fields: [
            { id: 'input', key: 'input', label: '输入', type: 'text', system: true },
            { id: 'reference_output', key: 'reference_output', label: '预期输出', type: 'text', system: true },
            { id: 'available_tools', key: 'available_tools', label: '可用 Tool', type: 'json' },
            { id: 'available_skills', key: 'available_skills', label: '可用 Skill', type: 'json' },
          ],
          cases,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setDatasetHint(`保存失败：${err.error || res.status}`);
        return;
      }
      setDatasetHint(`已存为数据集，共 ${cases.length} 条——可在「评测数据集」页管理`);
      setTimeout(() => setSaveOpen(false), 1200);
    } catch (e) {
      setDatasetHint(`保存失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setDatasetBusy(false);
    }
  };

  // ④ 门控输入：每条已选 case 的参考标注和 Tool/Skill 目录情况
  const gateCases = useMemo(
    () => selectedList.map((c) => ({
      hasReference: !!c.referenceOutput,
      hasDatasetInput: Boolean(
        c.datasetInput
        && normalizeDatasetInput(c.input).includes(normalizeDatasetInput(c.datasetInput)),
      ),
      hasToolCatalog: c.evaluatorContext !== null,
    })),
    [selectedList],
  );

  const allEvaluators = useMemo(() => {
    if (!skillPreset) {
      const cards = Array.from(new Map([...presetEvaluators, ...customEvaluators, ...Object.values(evaluatorVersionCards)].map(card => [card.id, evaluatorVersionCards[card.id] || card])).values());
      if (!isBenchmarkDataset || !benchmarkEvaluatorId) {
        return cards.filter((card) => !card.id.startsWith('benchmark:'));
      }
      const official = benchmarkEvaluatorCard({
        evaluatorKey: selectedDataset?.benchmark?.evaluatorKey || '',
        benchmarkName: selectedDataset?.benchmark?.displayName || 'Benchmark',
        presentation: selectedDataset?.benchmark?.presentation,
      });
      return [official, ...cards.filter((card) => !card.id.startsWith('benchmark:'))];
    }
    const catalog = new Map([...presetEvaluators, ...customEvaluators].map((card) => [card.id, card]));
    return filterSkillExperimentEvaluators(skillPreset, Array.from(catalog.values()));
  }, [benchmarkEvaluatorId, customEvaluators, isBenchmarkDataset, selectedDataset, skillPreset, evaluatorVersionCards]);

  useEffect(() => {
    if (!skillContext || selectedEvaluators.size > 0 || allEvaluators.length === 0) return;
    const defaults = (skillPreset
      ? SKILL_PRESET_EVALUATORS[skillPreset].filter((item) => item.selected).map((item) => item.id)
      : ['preset-agent-task-completion', 'preset-agent-trace-quality'])
      .filter((id) => allEvaluators.some((item) => item.id === id));
    if (!defaults.length) return;
    const timer = window.setTimeout(() => setRequestedEvaluators(new Set(defaults)), 0);
    return () => window.clearTimeout(timer);
  }, [allEvaluators, selectedEvaluators.size, skillContext, skillPreset]);

  const toggleEvaluator = (id: string) => {
    if (reliabilityMode || (isBenchmarkDataset && id === benchmarkEvaluatorId)) return;
    setRequestedEvaluators((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    setEvaluatorExecutionDraft((previous) => {
      const entries = Object.entries(previous.overrides).filter(([id]) => selectedEvaluators.has(id));
      return entries.length === Object.keys(previous.overrides).length ? previous : { ...previous, overrides: Object.fromEntries(entries) };
    });
  }, [selectedEvaluators]);

  const filteredEvaluators = filterEvaluatorCards(allEvaluators, evaluatorSearch, evaluatorSource);
  const evaluatorPageCount = Math.max(1, Math.ceil(filteredEvaluators.length / 12));
  const currentEvaluatorPage = Math.min(evaluatorPage, evaluatorPageCount);
  const visibleEvaluators = filteredEvaluators.slice((currentEvaluatorPage - 1) * 12, currentEvaluatorPage * 12);
  const evaluatorExecutionState = useMemo(() => {
    try { return { config: buildExecutionConfig(evaluatorExecutionDraft, selectedEvaluators, executionCapabilities), error: '' }; }
    catch (error) { return { config: undefined, error: (error as Error).message }; }
  }, [evaluatorExecutionDraft, selectedEvaluators, executionCapabilities]);

  // 监听 trace 不携带逐条预期输出、数据集输入或 Tool/Skill 目录，移除带前置条件的评估器。
  useEffect(() => {
    if (!watchMode) return;
    const timer = window.setTimeout(() => {
      setRequestedEvaluators((prev) => {
        const next = new Set(prev);
        for (const card of allEvaluators) {
          if (getEvaluatorMeta(card).requires.length > 0) next.delete(card.id);
        }
        return next.size === prev.size ? prev : next;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [watchMode, allEvaluators]);

  const selectedVersionError = versionedFlow && !isBenchmarkDataset && !versionBackendUnsupported
    ? [
      ...(expType === 'single' && selectedDatasetId ? [`dataset:${selectedDatasetId}`] : []),
      ...(agentVersionBusinessId ? [`agent:${agentVersionBusinessId}`] : []),
      ...Array.from(selectedEvaluators).map(id => `evaluator:${id}`),
    ].map(identity => versionErrors[identity]).find(Boolean) || '' : '';

  const submit = async () => {

    if (!user || submitting) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      if (isBenchmarkDataset && (!selectedTarget || !benchmarkModelValid || !selectedGenerated.size)) {
        throw new Error('请重新确认执行客户端、运行模型和作答题目');
      }
      if (skillTargetError) throw new Error(skillTargetError);
      if (selectedVersionError) throw new Error(`版本尚未成功加载：${selectedVersionError}。请重新选择对应版本后再开始实验。`);
      if (!evaluatorConfigLoaded) throw new Error(evaluatorLoadError || '正在加载评估器配置');
      if (evaluatorExecutionState.error) throw new Error(evaluatorExecutionState.error);
      if (executionConcurrencyRequired && !executionConcurrencyValid) throw new Error('执行并发必须为正整数');
      if (agentTimeoutRequired && !agentTimeoutValid) {
        throw new Error('Agent 单次执行上限必须是 30～3600 之间的整数秒数');
      }
      if (runtimeState.error) throw new Error(runtimeState.error);
      if (multiTurnTargetError) throw new Error(multiTurnTargetError);
      let assetVersions: WizardAssetVersionRefs | undefined;
      if (versionedFlow && !isBenchmarkDataset && !versionBackendUnsupported) {
        if (!apiKey) throw new Error('登录凭证未就绪，请刷新后重试');
        const resolveVersion = async (kind: 'agent' | 'dataset' | 'evaluator', businessId: string, versionId?: string) => {
          const query = new URLSearchParams({ kind, businessId, ...(versionId ? { versionId } : {}) });
          return evaluationAssetRequest<AssetVersionView>(apiKey, { query });
        };
        try {
          const evaluatorEntries = await Promise.all(Array.from(selectedEvaluators).filter(id => !id.startsWith('benchmark:')).map(async id => [id, (await resolveVersion('evaluator', id, evaluatorVersionIds[id])).selectedVersion.id] as const));
          assetVersions = {
            ...(expType === 'single' && selectedDatasetId ? { dataset: (await resolveVersion('dataset', selectedDatasetId, datasetVersionId)).selectedVersion.id } : {}),
            ...(agentVersionBusinessId ? { agent: (await resolveVersion('agent', agentVersionBusinessId, activeAgentVersionId)).selectedVersion.id } : {}),
            evaluators: Object.fromEntries(evaluatorEntries),
          };
        } catch (error) {
          if ((error as { status?: number }).status === 501) setVersionBackendUnsupported(true);
          else throw error;
        }
      }
      const casesPayload = [];
      for (const c of selectedList) {
        let actualOutput = c.actualOutput;
        // Trace 列表的摘要可能省略较长的输出。
        if (traceMode === 'existing' && expType !== 'llm' && skillPreset !== 'skill-ab' && !actualOutput) {
          const response = await apiFetch(`/api/observe/traces/export?executionId=${encodeURIComponent(c.executionId)}`);
          if (!response.ok) throw new Error('读取所选 Trace 的实际输出失败，请刷新后重试');
          const bundle = await response.json() as { executions?: Array<{ execution: { id: string; finalResult?: string | null } }> };
          const trace = bundle.executions?.find(item => item.execution.id === c.executionId)?.execution;
          if (!trace) throw new Error('所选 Trace 已变化，请重新选择');
          actualOutput = trace.finalResult ?? '';
        }
        casesPayload.push({
          executionId: traceMode === 'generate' ? undefined : c.executionId,
          taskId: c.taskId || undefined,
          input: c.input,
          datasetInput: c.datasetInput,
          actualOutput,
          referenceOutput: c.referenceOutput,
          evaluatorContext: c.evaluatorContext,
          faultInjectionType: c.faultInjectionType || undefined,
          values: c.values,
          datasetId: c.datasetId,
          datasetCaseId: c.datasetCaseId,
          ...(referenceOverrideFor(c) ? { referenceOverride: referenceOverrideFor(c) } : {}),
        });
      }
      const selectedEvaluatorConfigs = Object.fromEntries(
        Object.entries(evaluatorConfigs).filter(([id]) => selectedEvaluators.has(id)),
      );
      if (skillContext && (skillPreset === 'skill-ab' || traceMode === 'generate')) {
        if (skillPreset === 'skill-ab' && !validAbComparison) throw new Error('请选择有效的 A/B 对比：至少一组使用 Skill，且不能选择相同版本');
        let abDatasetId = selectedDatasetId;
        let abCaseIds = Array.from(selectedGenerated.keys());
        if (skillPreset === 'skill-ab' && traceMode === 'existing') {
          const snapshotResponse = await apiFetch('/api/agent-datasets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user,
              name: `${name.trim() || skillContext.skillName} · 已有 Trace 输入快照`,
              description: `Skill A/B 实验的冻结输入快照，来源于 ${selected.size} 条已选 Trace。`,
              targetAgent: agentName,
              targetSkill: skillContext.skillName,
              datasetKind: 'ideal_output',
              tags: ['skill-workbench', 'ab-trace-snapshot'],
              fields: [
                { id: 'input', key: 'input', label: '输入', type: 'text', system: true },
                { id: 'reference_output', key: 'reference_output', label: '预期输出', type: 'text', system: true },
              ],
              cases: selectedList.map((item) => ({
                input: item.input,
                expectedOutput: item.referenceOutput || '',
                values: item.values || {},
              })),
            }),
          });
          const snapshotResult = await snapshotResponse.json();
          if (!snapshotResponse.ok) throw new Error(snapshotResult.error || '冻结已有 Trace 输入失败');
          abDatasetId = String(snapshotResult.dataset?.id || '');
          abCaseIds = Array.isArray(snapshotResult.dataset?.cases)
            ? snapshotResult.dataset.cases.map((item: { id?: string }) => String(item.id || '')).filter(Boolean)
            : [];
        }
        if (!abDatasetId || abCaseIds.length === 0) throw new Error('Skill 实验需要至少一个有效 Case');
        const createResponse = await apiFetch(`/api/skill-workbench/skills/${encodeURIComponent(skillContext.skillName)}/experiments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user,
            sessionId: skillContext.sessionId,
            version: skillContext.skillVersion,
            preset: skillPreset,
            datasetId: abDatasetId,
            ...(skillPreset === 'skill-ab' ? { compareVersion: versionBEnabled ? compareVersion : null, versionAEnabled, versionBEnabled } : {}),
            optimizationRecordId: skillContext.optimizationRecordId,
            name,
            agentName,
            evaluatorIds: Array.from(selectedEvaluators),
            evaluatorConfigs: selectedEvaluatorConfigs,
            evaluatorExecutionConfig: evaluatorExecutionState.config,
            caseIds: abCaseIds,
            traceSource: traceMode,
            executionTarget: selectedTarget ? {
              workerId: selectedTarget.workerId,
              host: selectedTarget.host,
              platform: selectedTarget.platform,
              agent: selectedTarget.agent,
              model: genModel || null,
              ...(runtimeState.agentOptions ? { agentOptions: runtimeState.agentOptions } : {}),
            } : null,
            traceGenerationTarget: traceMode === 'generate' && selectedTarget ? {
              host: selectedTarget.host,
              platform: selectedTarget.platform,
              model: genModel || null,
              ...(runtimeState.agentOptions ? { agentOptions: runtimeState.agentOptions } : {}),
            } : null,
            agentTimeoutSeconds,
            ...(executionConcurrencyRequired ? { executionConcurrency } : {}),
          }),
        });
        const created = await createResponse.json();
        if (!createResponse.ok) throw new Error(created.error || '创建 Skill 实验失败');
        const experimentId = String(created.experiment?.id || '');
        const taskId = String(created.grayscaleTask?.id || '');
        const caseIds = Array.isArray(created.configSnapshot?.caseIds) ? created.configSnapshot.caseIds : [];
        if (!experimentId || !taskId || caseIds.length === 0) throw new Error('Skill 实验缺少执行配置');
        try {
          const runResponse = await apiFetch(`/api/debug/grayscale-tasks/${encodeURIComponent(taskId)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user, action: 'start', caseIds, evaluators: Array.from(selectedEvaluators) }),
          });
          const runResult = await runResponse.json().catch(() => ({}));
          if (!runResponse.ok) throw new Error(runResult.error || '启动 Skill 实验失败');
        } catch (runError) {
          const rollbackRes = await apiFetch(
            `/api/experiments/${encodeURIComponent(experimentId)}?user=${encodeURIComponent(user)}`,
            { method: 'DELETE' },
          ).catch(() => null);
          if (rollbackRes?.status === 409) {
            if (onCreated) onCreated(experimentId); else router.push(`/experiments/${experimentId}`);
            return;
          }
          throw runError;
        }
        if (onCreated) onCreated(experimentId); else router.push(`/experiments/${experimentId}`);
        return;
      }
      const res = await apiFetch('/api/experiments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-witty-api-key': apiKey } : {}) },
        body: JSON.stringify({
          user,
          name,
          agentName,
          ...(assetVersions ? { assetVersions } : {}),
          watchMode: expType === 'single' && traceMode === 'existing' ? watchMode : false,
          datasetId: selectedDatasetId || undefined,
          datasetCaseIds: traceMode === 'generate' ? Array.from(selectedGenerated.keys()) : undefined,
          traceSource: traceMode,
          executionTarget: traceMode === 'generate' && selectedTarget ? {
            workerId: selectedTarget.workerId,
            platform: selectedTarget.platform,
            agent: selectedTarget.agent,
            model: genModel || null,
            ...(runtimeState.agentOptions ? { agentOptions: runtimeState.agentOptions } : {}),
          } : undefined,
          agentTimeoutSeconds,
          ...(executionConcurrencyRequired ? { executionConcurrency } : {}),
          ...(reliabilityMode ? { reliability: { classes: reliabilityClasses, conditions: selectedReliabilityConditions } } : {}),
          ...(expType === 'llm' ? {
            type: 'llm',
            variableDimension: 'llm',
            groups: [{ key: 'A', value: groupAValue.trim() }, { key: 'B', value: groupBValue.trim() }],
          } : {
            cases: casesPayload,
          }),
          evaluatorIds: Array.from(selectedEvaluators),
          evaluatorConfigs: selectedEvaluatorConfigs,
          evaluatorExecutionConfig: evaluatorExecutionState.config,
          ...(!skillContext ? {
            configSnapshot: {
              schemaVersion: 1,
              datasetId: selectedDatasetId || null,
              caseIds: selectedList.map((item) => item.executionId),
              evaluatorIds: Array.from(selectedEvaluators),
              traceSource: traceMode,
              agentName,
              ...(agentLabel ? { agentLabel } : {}),
              watchMode: expType === 'single' && traceMode === 'existing' ? watchMode : false,
              type: expType,
              groups: expType === 'llm'
                ? [{ key: 'A', value: groupAValue.trim() }, { key: 'B', value: groupBValue.trim() }]
                : undefined,
              executionTarget: traceMode === 'generate' && selectedTarget ? {
                workerId: selectedTarget.workerId,
                platform: selectedTarget.platform,
                agent: selectedTarget.agent,
                model: genModel || null,
                timeoutSeconds: agentTimeoutSeconds,
                ...(runtimeState.agentOptions ? { agentOptions: runtimeState.agentOptions } : {}),
              } : null,
              fiOrchestrate: isReliabilityDataset,
              ...(executionConcurrencyRequired ? { executionConcurrency } : {}),
            },
          } : {}),
          ...(skillContext ? {
            scope: 'skill-workbench',
            skillName: skillContext.skillName,
            skillVersion: skillContext.skillVersion,
            preset: skillPreset,
            skillContext: {
              sessionId: skillContext.sessionId,
              skillName: skillContext.skillName,
              versionA: null,
              versionB: skillContext.skillVersion,
            },
            configSnapshot: {
              schemaVersion: 1,
              preset: skillPreset,
              datasetId: selectedDatasetId || null,
              caseIds: selectedList.map((item) => item.executionId),
              evaluatorIds: Array.from(selectedEvaluators),
              traceSource: traceMode,
              agentName,
              versionA: null,
              versionB: skillContext.skillVersion,
            },
          } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const message = typeof data?.error === 'string'
          ? data.error
          : typeof data?.error?.message === 'string'
            ? data.error.message
            : '创建实验失败';
        throw new Error(message);
      }
      const experimentId = String(data.id || '');
      if (!experimentId) throw new Error('创建实验后未返回实验 ID');
      // 「开始实验」= 创建后立即真跑评估器；详情页落地即 running 状态并自动轮询进度。
      const runBody = isBenchmarkDataset
        ? {}
        : expType === 'single' && traceMode === 'generate' && selectedTarget
        ? {
            fiOrchestrate: isReliabilityDataset,
            traceSource: 'generate',
            generateTrace: {
              workerId: selectedTarget.workerId,
              platform: selectedTarget.platform,
              agent: selectedTarget.agent,
              model: genModel || null,
              timeoutSeconds: agentTimeoutSeconds,
              ...(runtimeState.agentOptions ? { agentOptions: runtimeState.agentOptions } : {}),
            },
          }
        : {};
      try {
        const runRes = await apiFetch(`/api/experiments/${encodeURIComponent(experimentId)}/run?user=${encodeURIComponent(user)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(runBody),
        });
        if (!runRes.ok) {
          const err = await runRes.json().catch(() => ({}));
          throw new Error(String(err?.error || err?.code || '启动实验失败'));
        }
      } catch (runError) {
        const rollbackRes = await apiFetch(
          `/api/experiments/${encodeURIComponent(experimentId)}?user=${encodeURIComponent(user)}`,
          { method: 'DELETE' },
        ).catch(() => null);
        if (rollbackRes?.status === 409) {
          if (onCreated) onCreated(experimentId); else router.push(`/experiments/${experimentId}`);
          return;
        }
        throw runError;
      }
      if (onCreated) onCreated(experimentId); else router.push(`/experiments/${experimentId}`);
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : '创建实验失败');
      setSubmitting(false);
    }
  };

  const triggerDatasetReady = skillPreset !== 'trigger' || Boolean(
    selectedDatasetDetail
    && !triggerDatasetDirty
    && (selectedDatasetDetail.cases || []).length > 0
    && (selectedDatasetDetail.cases || []).every((item) => String(item.input || '').trim())
    && (selectedDatasetDetail.cases || []).some((item) => Boolean(item.values?.should_trigger))
    && (selectedDatasetDetail.cases || []).some((item) => !Boolean(item.values?.should_trigger)),
  );
  const datasetVersionReady = !versionedFlow || expType === 'llm' || isBenchmarkDataset || !selectedDatasetId || versionBackendUnsupported || datasetVersionStatus === 'ready';
  const step1Valid = name.trim() !== '' && agentName !== '' && triggerDatasetReady && datasetVersionReady && !selectedDatasetLoading
    && (!isBenchmarkDataset || Boolean(selectedTarget || selectedTargetKey))
    && (skillPreset !== 'skill-ab' || eligibleWizardDatasets.some((dataset) => dataset.id === selectedDatasetId))
    && (skillPreset !== 'skill-ab' || validAbComparison)
    && (expType === 'single' || (groupAValue.trim() !== '' && groupBValue.trim() !== '' && groupAValue.trim() !== groupBValue.trim()))
    && (!reliabilityMode || (Boolean(reliabilityCatalog) && reliabilityClasses.length > 0));
  // 对比模式：case 由 autoPairGroups 自动产生（POST /api/experiments 内部调），无需手选 trace
  // 监听模式允许 0 条已选 trace 起步（纯监听后续新 trace）
  const step2SelectionValid = traceMode === 'generate'
    ? generateAvailable && !multiTurnTargetError && selectedGenerated.size >= 1 && (skillPreset !== 'trigger' || Boolean(genModel))
    : (watchMode || selected.size >= 1);
  const step2Valid = expType === 'llm'
    || (!multiTurnModeError && step2SelectionValid && (!isBenchmarkDataset || benchmarkModelValid) && !runtimeState.error && (!executionConcurrencyRequired || executionConcurrencyValid) && (!agentTimeoutRequired || agentTimeoutValid)
      && (skillPreset !== 'skill-ab' || Boolean(selectedTarget)));
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const advanceFromTrace = async () => {
    if (!step2Valid || environmentBusy || traceAdvanceRef.current) return;
    if (multiTurnModeError) { environment.fail(multiTurnModeError); return; }
    traceAdvanceRef.current = true;
    agentsRequestIdRef.current += 1;
    setAdvancingTrace(true);
    try {
      if (environmentSelection) {
        setSelectedTargetKey(`${environmentSelection.clientId}::${environmentSelection.platform}`);
        if (!await environment.check()) return;
        try {
          const updated = await refreshAgents(true);
          if (!environment.isCurrent()) return;
          const target = updated.flatMap(item => item.targets).find(item => item.workerId === environmentSelection.clientId && item.platform === environmentSelection.platform && item.agent === environmentSelection.agent);
          const capabilityIssue = target && multiTurnSelected && !target.supportsMultiTurn
            ? { message: '当前客户端未上报多轮会话能力，请重新选择支持多轮的执行目标。' }
            : target && skillContext ? skillExecutionCapabilityIssue(target, skillPreset === 'trigger') : null;
          if (capabilityIssue) {
            environment.fail(capabilityIssue.message);
            return;
          }
          if (!target || (isBenchmarkDataset && !target.reportedByClient)) {
            environment.fail('刚检查的执行目标已变化或不再就绪，请确认主机与 Agent 后再次点击“下一步”。');
            return;
          }
        }
        catch {
          if (environment.isCurrent()) environment.fail('运行环境已准备，但执行目标信息刷新失败，请再次点击“下一步”。');
          return;
        }
      }
      setStep(3);
      setMaxVisited(value => Math.max(value, 3));
    } finally {
      traceAdvanceRef.current = false;
      setAdvancingTrace(false);
    }
  };

  const datasetSummaryName = isBenchmarkDataset
    ? benchmarkEvaluatorDatasetLabel(selectedDataset?.benchmark?.displayName || selectedDataset?.name)
    : selectedDataset?.name || '未选数据集';
  const stepSummaries = [
    `${name.trim() || '未命名'} · ${expType === 'llm' ? 'LLM 对比' : datasetSummaryName}`,
    expType === 'llm'
      ? `A=${groupAValue || '—'} B=${groupBValue || '—'}`
      : traceMode === 'generate'
        ? `${isBenchmarkDataset ? '生成作答' : '生成 Trace'} · ${selectedGenerated.size} case`
        : `选择 Trace · ${selected.size} 条`,
    expType === 'llm'
      ? '自动配对 Trace'
      : traceMode === 'generate'
        ? isBenchmarkDataset
          ? reliabilityPreviewSlots
            ? `${datasetSummaryName} · ${selectedList.length * reliabilityPreviewSlots.length} 次运行`
            : `${datasetSummaryName} 评测契约（内容隐藏）`
          : `数据集预期 ${annotated}/${selectedList.length}`
        : `参考 ${annotated}/${selectedList.length} · Tool/Skill 目录 ${capabilityCatalogAnnotated}/${selectedList.length}`,
    `已选 ${selectedEvaluators.size} 个`,
  ];

  // 各步 panel 内底部 footer：分隔线 + 右对齐 上一步/下一步
  const footer = (opts: { nextDisabled?: boolean; nextLabel?: string; onNext?: () => void }) => (
    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
      {step === 2 && environment.message && <div role={environment.failed ? 'alert' : 'status'} aria-live="polite" style={{ marginBottom: 10, whiteSpace: 'pre-line', fontSize: 12, color: environment.failed ? 'var(--error)' : 'var(--foreground-secondary)' }}>{environment.message}</div>}
    <div style={{
      display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8,
    }}>
      {step > 1 && (
        <button style={BTN_GHOST} disabled={environmentBusy} onClick={() => goTo(step - 1)}>← 上一步</button>
      )}
      <button
        disabled={opts.nextDisabled || environmentBusy}
        onClick={step === 2 ? () => void advanceFromTrace() : opts.onNext ?? (() => goTo(step + 1))}
        style={{
          ...BTN_PRIMARY,
          opacity: opts.nextDisabled || environmentBusy ? 0.5 : 1,
          cursor: opts.nextDisabled || environmentBusy ? 'not-allowed' : 'pointer',
        }}
      >
        {step === 2 && environmentBusy ? '检查与准备中…' : opts.nextLabel ?? (step === 1 && isBenchmarkDataset ? '下一步：配置作答 →' : NEXT_LABELS[step - 1])}
      </button>
    </div>
    </div>
  );

  return (
    <>
      {!embedded && <AppTopBar title="新建实验" />}
      <PageContainer className="[&>*]:shrink-0">
        {/* 页头 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '2px 0 12px' }}>
          <button
            type="button"
            style={{ ...BTN_GHOST, height: 26, padding: '0 9px', fontSize: 11.5 }}
            disabled={environmentBusy}
            onClick={() => {
              if (environmentBusy || traceAdvanceRef.current) return;
              if (onBack) onBack(); else router.push('/experiments');
            }}
          >
            ‹ 返回
          </button>
          <div>
            <h1 style={{ fontSize: 16, fontWeight: 800, letterSpacing: '-0.02em', margin: 0 }}>新建实验</h1>
            {skillContext && (
              <p style={{ margin: '3px 0 0', fontSize: 11, color: 'var(--foreground-muted)' }}>
                {skillPreset === 'trigger'
                  ? '复用平台标准四步实验向导，当前 Skill 上下文已自动带入。'
                  : <>当前 Skill：{skillContext.skillName}{skillPreset === 'use-case' && ` · v${skillContext.skillVersion}`}</>}
              </p>
            )}
          </div>
          <span style={{ flex: 1 }} />
          {skillPreset && <span style={{ ...CHIP, color: 'var(--primary)', background: 'var(--primary-subtle)' }}>{SKILL_PRESET_LABELS[skillPreset]}</span>}
        </div>

        <Stepper benchmark={isBenchmarkDataset} step={step} maxVisited={step === 1 && isBenchmarkDataset && !step1Valid ? 1 : maxVisited} summaries={stepSummaries} onJump={goTo} />
        <fieldset disabled={environmentBusy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>

        {step === 1 && (
          <div style={PANEL}>
            <div style={PANEL_B}>
              <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                gap: 14, marginBottom: 16,
              }}>
                <div>
                  <label style={FIELDLBL}>实验名称</label>
                  <input
                    style={INPUT}
                    value={name}
                    placeholder="如：客服 Agent 回答质量基线"
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="experiment-agent" style={FIELDLBL}>待执行 Agent *</label>
                  <select
                    style={{ ...INPUT, cursor: 'pointer' }}
                    id="experiment-agent"
                    value={agentName}
                    onChange={(e) => {
                      setAgentName(e.target.value);
                      setAgentVersionChoice(null);
                      setSelected(new Map());
                      setSelectedTargetKey('');
                      setGenModel('');
                      setPage(1);
                    }}
                  >
                    <option value="">请选择 Agent…</option>
                    {agentName && !agents.some(agent => agent.name === agentName) && <option value={agentName}>{agentName}</option>}
                    {agents.filter(agent => isBenchmarkDataset
                      ? agent.targets.some(target => target.reportedByClient)
                      : agent.traces > 0 || agent.executable).map((agent) => {
                      const isJiuwenEnterprise = agent.name.startsWith('jiuwen-ee-')
                        && agent.frameworks.includes(JIUWEN_AGENT_NAME);
                      const executableCount = isBenchmarkDataset
                        ? agent.targets.filter(target => target.reportedByClient).length
                        : agent.targets.length;
                      const availabilityLabel = executableCount
                        ? ` · ${isBenchmarkDataset ? '可选' : '可执行'} ${executableCount} 台` : '';
                      if (isJiuwenEnterprise && agent.label) {
                        return <option key={agent.name} value={agent.name}>{agent.label}{availabilityLabel}</option>;
                      }
                      const frameworks = agentFrameworkLabel(agent.frameworks);
                      return (
                        <option key={agent.name} value={agent.name}>
                          {agent.label || agent.name}
                          {frameworks && ` · ${frameworks}`}
                          {agent.traces ? ` · ${agent.traces} 条 Trace` : ''}
                          {availabilityLabel}
                        </option>
                      );
                    })}
                  </select>
                  <div style={FIELD_HINT}>
                    {isBenchmarkDataset ? '候选来自客户端上报。选择题目和主机后，下一步会检查运行环境。'
                      : '候选项为具有历史 Trace 的 Agent 与所有在线客户端可执行 Agent 的并集'}
                  </div>
                  {agentListWarnings.filter(item => !isBenchmarkDataset || item.code === 'AGENT_LIST_UNAVAILABLE').map(item => (
                    <div key={item.code} role="status" style={FIELD_HINT}>{item.message}</div>
                  ))}
                  {!isBenchmarkDataset && agents.length === 0 && agentProbeDiagnostics.length > 0 && (
                    <ul aria-label="Agent 探测诊断" style={{ fontSize: 12, color: 'var(--foreground-secondary)', paddingLeft: 18 }}>
                      {agentProbeDiagnostics.map((item, index) => (
                        <li key={index}>{item.host ? `${item.host}：` : ''}{item.message}</li>
                      ))}
                    </ul>
                  )}
                  {!isBenchmarkDataset && agentName && !selectedAgent && (
                    <div style={{ fontSize: 10, color: 'var(--error)', marginTop: 5 }}>
                      当前 Agent 已不在最新候选中，请重新选择
                    </div>
                  )}
                </div>
              </div>

              <div style={{ marginBottom: 16 }}>
                <label style={FIELDLBL}>评测数据集{skillPreset === 'skill-ab' ? ' *' : '（可选）'}</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="评测数据集"
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                        style={INPUT}
                        disabled={skillPreset === 'skill-ab' && eligibleWizardDatasets.length === 0}
                      >
                        <span className="min-w-0 flex-1 truncate" title={selectedDatasetLabel}>{selectedDatasetLabel}</span>
                        <ChevronDown size={14} className="shrink-0 text-foreground-muted" aria-hidden />
                      </button>
                    </DropdownMenuTrigger>
                    {/* Portal 避开向导滚动容器；按触发框宽度和视口剩余空间约束列表。 */}
                    <DropdownMenuContent
                      align="start"
                      side="bottom"
                      collisionPadding={8}
                      className="overflow-y-auto"
                      style={{
                        width: 'var(--radix-dropdown-menu-trigger-width)',
                        maxWidth: 'var(--radix-dropdown-menu-content-available-width)',
                        maxHeight: 'min(320px, var(--radix-dropdown-menu-content-available-height))',
                      }}
                    >
                      <DropdownMenuRadioGroup value={selectedDatasetId} onValueChange={(value) => void selectWizardDataset(value)}>
                        {skillPreset !== 'skill-ab' && (
                          <DropdownMenuRadioItem value="">{datasetPlaceholder}</DropdownMenuRadioItem>
                        )}
                        {wizardDatasetOptions.map((option) => (
                          <DropdownMenuRadioItem key={option.value} value={option.value} textValue={option.label} className="items-start">
                            <span className="min-w-0 whitespace-normal break-words">{option.label}</span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {skillPreset === 'trigger' && (
                    <button type="button" style={{ ...BTN_OUTLINE_SM, height: 34 }} disabled={generatingTriggerDataset} onClick={() => void generateTriggerDataset()}>
                      {generatingTriggerDataset ? '生成中…' : 'AI 新建触发分析数据集'}
                    </button>
                  )}
                </div>
                {versionedFlow && expType === 'single' && !isBenchmarkDataset && selectedDatasetId && <div className="mt-2">
                  <AssetVersionPicker kind="dataset" businessId={selectedDatasetId} value={datasetVersionId}
                    onLoad={applyDatasetVersion} onStatus={setDatasetVersionStatus} onError={error => handleVersionError(`dataset:${selectedDatasetId}`, error)} />
                </div>}
                <div style={{ fontSize: 10, color: 'var(--foreground-muted)', marginTop: 5 }}>
                  {selectedDatasetLoading
                    ? '正在加载数据集 Case…'
                    : skillPreset === 'skill-ab' && eligibleWizardDatasets.length === 0
                      ? '暂无可用数据集，请先创建非触发分析数据集。'
                    : isBenchmarkDataset
                      ? '客户端在同一次 Harbor Trial 中完成作答和评分，平台展示结果。'
                    : skillPreset === 'trigger'
                      ? '仅展示当前 Skill 的触发分析数据集；该数据集可用于同一 Skill 的不同版本回归'
                      : '可选择非触发分析数据集。'}
                </div>
              </div>

              {skillPreset === 'trigger' && selectedDatasetDetail && (
                <div style={{ marginBottom: 16, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
                  <div style={{ ...PANEL_H, padding: '9px 12px' }}>
                    <b style={{ fontSize: 12 }}>{selectedDatasetDetail.name}</b>
                    <span style={{ ...CHIP, color: 'var(--success)', background: 'var(--tag-green-bg)' }}>
                      {triggerDatasetDirty ? '已修改' : '已生成'} {selectedDatasetDetail.cases?.length || 0} 条
                    </span>
                    <span style={{ flex: 1 }} />
                    <button type="button" style={{ ...BTN_GHOST, height: 26, padding: '0 8px', fontSize: 11 }} onClick={() => setTriggerDatasetExpanded((value) => !value)}>
                      {triggerDatasetExpanded ? '收起用例' : `查看 ${selectedDatasetDetail.cases?.length || 0} 条用例`}
                    </button>
                  </div>
                  {[true, false].map((shouldTrigger) => {
                    const cases = (selectedDatasetDetail.cases || []).filter((item) => Boolean(item.values?.should_trigger) === shouldTrigger);
                    const sample = cases[0];
                    return (
                      <div key={String(shouldTrigger)} style={{ display: 'grid', gridTemplateColumns: '105px minmax(0,1fr) 80px', gap: 10, alignItems: 'center', padding: '9px 12px', borderTop: '1px solid var(--border)', fontSize: 11.5 }}>
                        <span style={{ ...CHIP, justifyContent: 'center', color: shouldTrigger ? 'var(--success)' : 'var(--error)', background: shouldTrigger ? 'var(--tag-green-bg)' : 'var(--tag-red-bg)' }}>
                          {shouldTrigger ? '应触发' : '不应触发'} {cases.length}
                        </span>
                        <b style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sample?.input || '暂无用例'}</b>
                        <span style={{ color: 'var(--foreground-muted)', textAlign: 'right' }}>{shouldTrigger ? '应触发' : '不触发'}</span>
                      </div>
                    );
                  })}
                  {triggerDatasetExpanded && (
                    <div style={{ borderTop: '1px solid var(--border)', background: 'var(--background-secondary)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px' }}>
                        <b style={{ fontSize: 12 }}>用例明细</b>
                        <span style={{ flex: 1 }} />
                        <span style={{ ...CHIP, color: triggerDatasetDirty ? 'var(--warning)' : 'var(--success)', background: triggerDatasetDirty ? 'var(--tag-amber-bg)' : 'var(--tag-green-bg)' }}>
                          {triggerDatasetDirty ? '有未保存修改' : '已保存'}
                        </span>
                      </div>
                      {[true, false].map((shouldTrigger) => {
                        const cases = (selectedDatasetDetail.cases || []).map((item, index) => ({ item, index })).filter(({ item }) => Boolean(item.values?.should_trigger) === shouldTrigger);
                        return (
                          <div key={String(shouldTrigger)} style={{ padding: '0 12px 12px' }}>
                            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 7, fontSize: 10.5, color: 'var(--foreground-muted)' }}>
                              <span style={{ ...CHIP, color: shouldTrigger ? 'var(--success)' : 'var(--error)', background: shouldTrigger ? 'var(--tag-green-bg)' : 'var(--tag-red-bg)' }}>
                                {shouldTrigger ? '应触发' : '不应触发'} {cases.length}
                              </span>
                              {shouldTrigger ? '这些输入应调用当前 Skill' : '这些输入不应调用当前 Skill'}
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              {cases.map(({ item, index }) => {
                                const caseId = String(item.id || `dataset-case-${index}:${item.input || ''}`);
                                return (
                                  <div key={caseId} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                                    <input aria-label="用例输入" style={{ ...INPUT, height: 30, flex: 1 }} value={item.input || ''} onChange={(event) => updateTriggerDatasetCase(caseId, { input: event.target.value })} />
                                    <button type="button" onClick={() => updateTriggerDatasetCase(caseId, { shouldTrigger: !shouldTrigger })} style={{ ...BTN_OUTLINE_SM, minWidth: 88 }}>
                                      {shouldTrigger ? '转为不触发' : '转为应触发'}
                                    </button>
                                    <button type="button" aria-label="删除用例" onClick={() => deleteTriggerDatasetCase(caseId)} style={{ ...BTN_GHOST, width: 28, padding: 0, color: 'var(--foreground-muted)' }}><Trash2 size={13} /></button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderTop: '1px solid var(--border)' }}>
                        <button type="button" style={BTN_OUTLINE_SM} onClick={addTriggerDatasetCase}><Plus size={13} /> 新增用例</button>
                        <span style={{ fontSize: 10.5, color: 'var(--foreground-muted)' }}>新用例默认为“应触发”，可一键转换。</span>
                        <span style={{ flex: 1 }} />
                        <button type="button" style={{ ...BTN_PRIMARY, height: 28 }} disabled={!triggerDatasetDirty || savingTriggerDataset} onClick={() => void saveTriggerDataset()}>
                          {savingTriggerDataset ? '保存中…' : '保存变更'}
                        </button>
                      </div>
                    </div>
                  )}
                  </div>
              )}

              {skillPreset === 'trigger' && !triggerDatasetReady && (
                <div style={{ margin: '-6px 0 14px', fontSize: 10.5, color: 'var(--warning)' }}>
                  请选择触发数据集，确保同时有应触发/不应触发用例，并先保存已编辑的变更。
                </div>
              )}

              <label style={FIELDLBL}>实验类型</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {skillContext ? (
                  <span style={{
                    ...FCHIP,
                    background: 'var(--primary-subtle)', border: '1px solid var(--primary-subtle-border)',
                    color: 'var(--primary)', cursor: 'default',
                  }}>
                    {skillPreset === 'skill-ab' ? 'Skill 版本对比' : '🎯 无变量 · 单组'}
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setReliabilityMode(false);
                        if (expType === 'single') return;
                        setExpType('single');
                        setTraceMode(selectedDatasetId ? 'generate' : 'existing');
                        setWatchMode(false);
                      }}
                      style={{
                        ...FCHIP,
                        background: expType === 'single' && !reliabilityMode ? 'var(--primary-subtle)' : 'var(--background-secondary)',
                        border: `1px solid ${expType === 'single' && !reliabilityMode ? 'var(--primary-subtle-border)' : 'var(--border)'}`,
                        color: expType === 'single' && !reliabilityMode ? 'var(--primary)' : 'var(--foreground-muted)',
                        cursor: 'pointer',
                      }}
                    >🎯 无变量 · 单组</button>
                    <button
                      type="button"
                      disabled={isBenchmarkDataset}
                      title={isBenchmarkDataset ? 'Benchmark 数据集仅支持单组实验' : undefined}
                      onClick={() => {
                        if (isBenchmarkDataset) return;
                        setExpType('llm');
                        setTraceMode('existing');
                        setWatchMode(false);
                      }}
                      style={{
                        ...FCHIP,
                        background: expType === 'llm' ? 'var(--group-a-subtle)' : 'var(--background-secondary)',
                        border: `1px solid ${expType === 'llm' ? 'var(--group-a-subtle-border)' : 'var(--border)'}`,
                        color: expType === 'llm' ? 'var(--group-a)' : 'var(--foreground-muted)',
                        cursor: isBenchmarkDataset ? 'not-allowed' : 'pointer',
                        opacity: isBenchmarkDataset ? 0.45 : 1,
                      }}
                    >🔄 LLM 对比</button>
                    <button
                      type="button"
                      aria-pressed={reliabilityMode}
                      disabled={!reliabilityAvailable}
                      title={reliabilityAvailable ? undefined : '可靠性评测仅支持 Harbor Benchmark 数据集'}
                      onClick={() => {
                        if (!reliabilityAvailable) return;
                        setExpType('single');
                        setTraceMode('generate');
                        setWatchMode(false);
                        setReliabilityMode(true);
                      }}
                      style={{
                        ...FCHIP,
                        background: reliabilityMode ? 'var(--primary-subtle)' : 'var(--background-secondary)',
                        border: `1px solid ${reliabilityMode ? 'var(--primary-subtle-border)' : 'var(--border)'}`,
                        color: reliabilityMode ? 'var(--primary)' : 'var(--foreground-muted)',
                        cursor: reliabilityAvailable ? 'pointer' : 'not-allowed',
                        opacity: reliabilityAvailable ? 1 : 0.45,
                      }}
                    >🛡 可靠性评测</button>
                    {['Agent 框架对比', 'Skill 版本对比'].map((t) => (
                      <span key={t} title="即将支持" style={{ ...FCHIP, background: 'var(--background-secondary)', color: 'var(--foreground-muted)', cursor: 'not-allowed', border: '1px dashed var(--border)' }}>{t}</span>
                    ))}
                  </>
                )}
              </div>
              {reliabilityMode && (
                <ReliabilityClassPicker
                  catalog={reliabilityCatalog}
                  error={reliabilityCatalogError}
                  selected={reliabilityClasses}
                  onChange={setReliabilityClasses}
                  selectedSubtypes={reliabilitySubtypes}
                  onSubtypesChange={(key, subtypes) => setReliabilitySubtypes(current => ({ ...current, [key]: subtypes }))}
                />
              )}
              {skillContext && skillPreset === 'skill-ab' && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14, marginTop: 14 }}>
                  <div>
                    <label style={FIELDLBL}>A 组 · 基线</label>
                    <select aria-label="A 组基线" style={{ ...INPUT, cursor: 'pointer' }} value={versionAEnabled ? 'current' : 'none'} onChange={(event) => {
                      const enabled = event.target.value === 'current';
                      setVersionAEnabled(enabled);
                      if (enabled && versionBEnabled && compareVersion === skillContext.skillVersion) {
                        setCompareVersion(skillContext.versions.find((item) => item.version !== skillContext.skillVersion)?.version ?? null);
                      } else if (!enabled && (!versionBEnabled || compareVersion === null)) {
                        setVersionBEnabled(true);
                        setCompareVersion(skillContext.skillVersion);
                      }
                    }}>
                      <option value="current">v{skillContext.skillVersion} · 当前工作版本</option>
                      <option value="none">无 Skill</option>
                    </select>
                  </div>
                  <div>
                    <label style={FIELDLBL}>B 组 · 对比版本</label>
                    <select aria-label="B 组对比版本" style={{ ...INPUT, cursor: 'pointer' }} value={versionBEnabled ? compareVersion ?? '' : 'none'} onChange={(event) => {
                      setVersionBEnabled(event.target.value !== 'none');
                      setCompareVersion(event.target.value === '' || event.target.value === 'none' ? null : Number(event.target.value));
                    }}>
                      <option value="">请选择 Skill 版本</option>
                      {versionAEnabled && <option value="none">无 Skill</option>}
                      {skillContext.versions.filter((item) => !versionAEnabled || item.version !== skillContext.skillVersion).map((item) => (
                        <option key={item.id} value={item.version}>v{item.version}{item.version === skillContext.skillVersion ? ' · 当前工作版本' : ''}</option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
              {!skillContext && expType === 'llm' && (
                <div style={{ marginTop: 12, display: 'flex', gap: 12 }}>
                  {(['A', 'B'] as const).map((key) => {
                    const val = key === 'A' ? groupAValue : groupBValue;
                    const setVal = key === 'A' ? setGroupAValue : setGroupBValue;
                    const color = key === 'A' ? 'var(--group-a)' : 'var(--group-b)';
                    const subtle = key === 'A' ? 'var(--group-a-subtle)' : 'var(--group-b-subtle)';
                    return (
                      <div key={key} style={{ flex: 1, padding: 12, borderRadius: 10, border: `1px solid ${subtle}`, background: subtle }}>
                        <div style={{ fontSize: 11, fontWeight: 600, color, marginBottom: 6 }}>{key} 组 · 模型取值</div>
                        <input
                          list={`agent-models-${key}`}
                          value={val}
                          onChange={(e) => setVal(e.target.value)}
                          placeholder="如 glm-4.7"
                          style={{ width: '100%', padding: '6px 8px', fontSize: 12, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--background)', color: 'var(--foreground)', fontFamily: 'var(--font-mono, monospace)' }}
                        />
                        <datalist id={`agent-models-${key}`}>
                          {agentModels.map((m) => <option key={m} value={m} />)}
                        </datalist>
                      </div>
                    );
                  })}
                </div>
              )}
              {!skillContext && expType === 'llm' && groupAValue.trim() !== '' && groupBValue.trim() !== '' && groupAValue.trim() === groupBValue.trim() && (
                <div style={{ marginTop: 8, fontSize: 11, color: 'var(--warning)' }}>⚠ A/B 两组取值不可相同</div>
              )}
              {submitError && <p style={{ margin: '10px 0 0', color: 'var(--error)', fontSize: 12 }}>{submitError}</p>}
              {footer({ nextDisabled: !step1Valid })}
            </div>
          </div>
        )}

        {step === 2 && expType === 'llm' && (
          <div style={PANEL}>
            <div style={PANEL_B}>
              <div style={{ ...CARD_NOTE, marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--foreground)', marginBottom: 6 }}>LLM 对比 · 自动配对</div>
                <div style={{ fontSize: 12, color: 'var(--foreground-secondary)', lineHeight: 1.6 }}>
                  系统将按 Agent「{displayAgentName || '—'}」的 Trace 自动配对 A 组（{groupAValue || '—'}）与 B 组（{groupBValue || '—'}）：
                  按任务输入精确匹配，三条件判定可比性（输入相同 + 各组模型取值匹配 + Agent/Skill 版本一致）。
                  <span style={{ color: 'var(--foreground-muted)' }}>可比配对自动纳入实验；不可比/未配对单列展示，不进入统计分母。</span>
                </div>
              </div>
              {footer({ nextDisabled: !step2Valid })}
            </div>
          </div>
        )}

        {step === 2 && expType === 'single' && traceMode === 'generate' && (
          <div style={PANEL}>
            <div style={PANEL_B}>
              <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 4 }}>{isBenchmarkDataset ? '配置 Benchmark 作答' : '选择 Trace 来源'}</div>
              <div style={{ fontSize: 12, color: 'var(--foreground-muted)', marginBottom: 12 }}>
                {isBenchmarkDataset
                  ? `选择运行 ${agentName} 的客户端、模型和本次要作答的题目。`
                  : '选择运行主机 IP 与模型，再从数据集 Case 中选择需要运行的条目。'}
              </div>
              {!isBenchmarkDataset && <div style={{ display: 'inline-flex', gap: 4, padding: 4, border: '1px solid var(--border)', borderRadius: 10, marginBottom: 14 }}>
                <button
                  type="button"
                  style={{ ...BTN_GHOST, height: 30, cursor: 'pointer' }}
                  onClick={() => setTraceMode('existing')}
                >选择 Trace</button>
                <button type="button" style={{ ...BTN_PRIMARY, height: 30 }} onClick={() => setTraceMode('generate')}>生成 Trace</button>
              </div>}

              {!skillContext && !isBenchmarkDataset && !isReliabilityDataset && (
                <p className="mb-3 text-xs text-foreground-muted">
                  Agent 会根据任务和运行环境选择可用的 Skill。要评测指定版本，请从 Skill 工作台新建用例实验。
                </p>
              )}

              {skillPreset === 'skill-ab' && (
                <div style={{ padding: '9px 11px', marginBottom: 12, borderRadius: 8, background: 'var(--primary-subtle)', color: 'var(--foreground-secondary)', fontSize: 11.5 }}>
                  <b style={{ color: 'var(--primary)' }}>Skill 版本对比</b>：相同 Case 将分别按 A、B 两侧的 Skill 配置生成 Trace，并按任务输入自动配对。
                </div>
              )}

              {!generateAvailable && !benchmarkTargetUnavailable ? (
                <div style={{ padding: 18, border: '1px dashed var(--border-dark)', borderRadius: 10, color: 'var(--foreground-secondary)', fontSize: 12, lineHeight: 1.6 }}>
                  {!selectedDataset
                    ? '生成 Trace 需要数据集 Case，请返回第一步选择评测数据集。'
                    : skillPreset === 'trigger'
                      ? '没有上报只读触发分析能力的在线 OpenCode 客户端，请检查客户端状态和能力探测结果。'
                    : isBenchmarkDataset
                      ? '当前没有在线客户端上报这个 Agent，请确认主机已连接并完成 Agent 探测。'
                    : isReliabilityDataset
                      ? '当前 Agent 在已配置客户端中没有在线可执行主机，请前往“客户端配置”检查客户端状态和扫描结果。'
                    : skillContext
                      ? '当前 Agent 没有上报 Skill 版本隔离能力的在线 OpenCode 客户端，请检查常驻客户端版本和能力探测结果。'
                      : '所选 Agent 当前没有可用于生成 Trace 的运行主机。请检查下方客户端诊断，或选择客户端已扫描到的 Agent。'}
                  {unavailableSkillTargets.length > 0 && (
                    <ul aria-label="Skill 执行目标不可用原因" style={{ margin: '10px 0 0', paddingLeft: 20 }}>
                      {unavailableSkillTargets.map(({ target, message }) => (
                        <li key={`${target.workerId}::${target.platform}`}>{executionTargetLabel(target)}：{message}</li>
                      ))}
                    </ul>
                  )}
                  {!isBenchmarkDataset && !isReliabilityDataset && agentProbeDiagnostics.length > 0 && (
                    <ul aria-label="Trace 生成客户端诊断" style={{ margin: '10px 0 0', paddingLeft: 20 }}>
                      {agentProbeDiagnostics.filter(item => !item.platform || !selectedAgent?.frameworks.length || selectedAgent.frameworks.includes(item.platform)).map((item, index) => (
                        <li key={`${item.clientId || item.code}:${item.platform || ''}:${index}`}>
                          {item.host ? `${item.host}${item.platform ? ` · ${item.platform}` : ''}：` : ''}{item.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', alignItems: 'start', gap: 12, marginBottom: 10 }}>
                <div>
                  <label htmlFor="experiment-execution-target" style={FIELDLBL}>{isBenchmarkDataset ? '执行客户端 *' : '运行主机 IP *'}</label>
                  <select
                    id="experiment-execution-target"
                    style={{ ...INPUT, cursor: 'pointer' }}
                    value={effectiveTargetKey}
                    disabled={!targetOptions.length}
                    onChange={(e) => {
                      setSelectedTargetKey(e.target.value);
                      setGenModel('');
                    }}
                  >
                    {benchmarkTargetUnavailable && (
                      <option value={effectiveTargetKey} disabled>
                        {benchmarkTargetDisplay?.key === effectiveTargetKey ? benchmarkTargetDisplay.label : '已选执行客户端'} · 暂不可用
                      </option>
                    )}
                    {targetOptions.map((target) => (
                      <option key={`${target.workerId}::${target.platform}`} value={`${target.workerId}::${target.platform}`} disabled={multiTurnSelected && !target.supportsMultiTurn}>
                        {executionTargetLabel(target)}{multiTurnSelected && !target.supportsMultiTurn ? ' · 不支持多轮' : ''}
                      </option>
                    ))}
                  </select>
                  {benchmarkTargetUnavailable && (
                    <div role="status" style={{ ...FIELD_HINT, color: 'var(--error)' }}>已选客户端暂不可用。可以等待恢复，或选择其他客户端并重新选择模型。</div>
                  )}
                </div>
                <div>
                  <label htmlFor="experiment-runtime-model" style={FIELDLBL}>运行模型 *</label>
                  {benchmarkTargetUnavailable ? (
                    <input id="experiment-runtime-model" style={INPUT} value={genModel} placeholder="请选择运行模型" readOnly disabled />
                  ) : isBenchmarkDataset && selectedTarget ? (
                    <>
                      <RuntimeModelSelect key={effectiveTargetKey} id="experiment-runtime-model" allowDefault={false}
                        models={selectedTarget.models} value={benchmarkModelValid ? genModel : ''} onChange={setGenModel} />
                      {!selectedTarget.models.some(model => model.id) && (
                        <div style={FIELD_HINT}>客户端未上报可用模型。请检查 {displayAgentName} 的模型配置和 Insight 客户端版本。</div>
                      )}
                    </>
                  ) : (
                    <RuntimeModelSelect key={effectiveTargetKey} id="experiment-runtime-model" allowDefault={skillPreset !== 'trigger'}
                      models={selectedTarget?.models} value={genModel} onChange={setGenModel} />
                  )}
                </div>
                  {executionConcurrencyRequired && (
                    <div>
                      <label htmlFor="experiment-execution-concurrency" style={FIELDLBL}>执行并发</label>
                      <input id="experiment-execution-concurrency" style={{ ...INPUT,
                        borderColor: executionConcurrencyValid ? 'var(--input-border)' : 'var(--error)' }}
                        type="number" min={1} step={1} value={executionConcurrencyInput} aria-invalid={!executionConcurrencyValid}
                        onChange={(event) => setExecutionConcurrencyInput(event.target.value)} aria-label="执行并发" />
                      <div style={FIELD_HINT}>控制本实验同时执行的 Case 数，请根据所选客户端资源及其他运行任务设置。</div>
                      {!executionConcurrencyValid && <div style={{ ...FIELD_HINT, color: 'var(--error)' }} role="alert">执行并发必须为正整数</div>}
                    </div>
                  )}
                  <AgentTimeoutField
                    value={agentTimeoutInput}
                    valid={agentTimeoutValid}
                    preset={skillPreset}
                    onChange={setAgentTimeoutInput}
                  />
              </div>
              {versionedFlow && agentVersionBusinessId && <div className="mb-3">
                <AssetVersionPicker key={agentVersionBusinessId} kind="agent" businessId={agentVersionBusinessId}
                  value={activeAgentVersionId} allowNewAgent onError={error => handleVersionError(`agent:${agentVersionBusinessId}`, error)}
                  onLoad={view => { clearVersionError(`agent:${view.head.businessId}`); setAgentVersionChoice({ businessId: view.head.businessId, versionId: view.selectedVersion.id }); }} />
                <p className="mt-1 text-xs text-foreground-muted">版本用于记录用户登记的 Agent 定义；实际代码由以上执行目标提供。</p>
              </div>}
              {multiTurnTargetError && <p role="alert" className="mb-3 text-sm text-error">{multiTurnTargetError}</p>}
              {isBenchmarkDataset && traceMode === 'generate' && benchmarkPresentation?.execution?.notice && (
                <p className="mb-4 text-xs text-foreground-muted">{benchmarkPresentation.execution.notice}</p>
              )}
              {runtimeState.migration && runtimeState.definition && <RuntimeOptionMigration migration={runtimeState.migration}
                onConfirm={() => updateRuntimeInputs(optionsToInputs(runtimeState.definition!, runtimeState.migration!.options))} />}
              {runtimeParameterEditorVisible && runtimeState.active && runtimeState.definition && <RuntimeOptionsFields key={`${runtimeTargetKey}:${runtimeState.definition.definitionDigest}`} definition={runtimeState.definition} value={runtimeState.inputs} error={runtimeState.error}
                onChange={updateRuntimeInputs} templateControls={runtimeState.definition.configuration?.version === 2 ? <RuntimeParameterTemplates
                  key={`templates:${user}:${runtimeTargetKey}:${runtimeState.definition.definitionDigest}`} user={user}
                  definition={runtimeState.definition} options={runtimeState.agentOptions} error={runtimeState.error}
                  onApply={options => updateRuntimeInputs(optionsToInputs(runtimeState.definition!, options))} /> : undefined} />}
              {(!runtimeState.active || (!runtimeParameterEditorVisible && !runtimeState.migration)) && runtimeState.error && <div className="mb-4 flex items-center gap-2">
                <p className="text-sm text-error" role="alert">{runtimeState.error}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => setRuntimeDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== runtimeTargetKey)))}>清除已保存参数</Button>
              </div>}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>数据集 Case</div>
                {!isBenchmarkDataset && <span style={{ flex: 1 }} />}
                {reliabilityPreviewSlots && (
                  <span style={{ fontSize: 12, color: 'var(--foreground-secondary)' }}>
                    可靠性评测：{selectedGenerated.size} 题 × {reliabilityPreviewSlots.length} = {selectedGenerated.size * reliabilityPreviewSlots.length} 次运行
                  </span>
                )}
                <span style={{ fontSize: 11.5, color: isBenchmarkDataset ? BTN_GHOST.color : 'var(--foreground-muted)' }}>
                  {isBenchmarkDataset ? '已选' : '已选择'} {selectedGenerated.size} / {generationCases.length}
                </span>
                <button
                  type="button"
                  style={BTN_GHOST}
                  onClick={() => {
                    const next = new Map<string, SelectedCase>();
                    for (const item of generationCases) next.set(item.executionId, item);
                    setSelectedGenerated(next);
                  }}
                >
                  全选
                </button>
                <button
                  type="button"
                  style={BTN_GHOST}
                  onClick={() => setSelectedGenerated(new Map())}
                >
                  {isBenchmarkDataset ? '清空选择' : '取消全选'}
                </button>
              </div>
              {isBenchmarkDataset && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <div style={{ position: 'relative', width: 'min(420px, 100%)' }}>
                    <Search
                      size={15}
                      style={{ position: 'absolute', left: 10, top: 9, color: 'var(--foreground-muted)', pointerEvents: 'none' }}
                    />
                    <input
                      aria-label={benchmarkPresentation?.caseTable.searchPlaceholder || '搜索 Benchmark Case'}
                      value={benchmarkInstanceSearch}
                      onChange={(event) => setBenchmarkInstanceSearch(event.target.value)}
                      placeholder={benchmarkPresentation?.caseTable.searchPlaceholder || '搜索 Benchmark Case'}
                      style={{ ...INPUT, height: 32, paddingLeft: 32, paddingRight: benchmarkInstanceSearch ? 32 : 10 }}
                    />
                    {benchmarkInstanceSearch && (
                      <button
                        type="button"
                        aria-label="清空 Benchmark Case 搜索"
                        onClick={() => setBenchmarkInstanceSearch('')}
                        style={{ position: 'absolute', right: 8, top: 7, padding: 2, border: 0, background: 'transparent', color: 'var(--foreground-muted)', cursor: 'pointer' }}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  {benchmarkInstanceSearch.trim() && (
                    <span style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>
                      找到 {filteredGenerationCases.length} 条
                    </span>
                  )}
                </div>
              )}
              <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'auto', maxHeight: 360 }}>
                {generationCases.length === 0 ? (
                  <div style={{ padding: 16, fontSize: 12, color: 'var(--foreground-muted)' }}>数据集暂无 case</div>
                ) : isBenchmarkDataset ? (
                  filteredGenerationCases.length === 0 ? (
                    <div style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--foreground-muted)' }}>
                      未找到匹配的 Case
                    </div>
                  ) : (
                    <table style={{ width: '100%', minWidth: 820, borderCollapse: 'collapse', tableLayout: 'fixed', marginTop: 0 }}>
                      <thead>
                        <tr>
                          <th style={{ ...STICKY_TH, width: 44 }} aria-label="选择" />
                          {benchmarkCaseColumns.map((column) => (
                            <th
                              key={column.path}
                              title={column.description}
                              style={{ ...STICKY_TH, width: column.width, minWidth: column.width }}
                            >
                              {column.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredGenerationCases.map((item) => {
                          const caseLabel = benchmarkPresentationText(
                            benchmarkPresentationValue(item, 'externalCaseId'),
                          );
                          const checked = selectedGenerated.has(item.executionId);
                          return (
                            <tr
                              key={item.executionId}
                              onClick={() => {
                                setSelectedGenerated((previous) => {
                                  const next = new Map(previous);
                                  if (next.has(item.executionId)) next.delete(item.executionId);
                                  else next.set(item.executionId, item);
                                  return next;
                                });
                              }}
                              style={{ cursor: 'pointer', background: checked ? 'var(--primary-subtle)' : 'transparent' }}
                            >
                              <td style={{ ...TD, width: 44 }}>
                                <input
                                  type="checkbox"
                                  aria-label={`选择 ${caseLabel}`}
                                  checked={checked}
                                  onClick={(event) => event.stopPropagation()}
                                  onChange={() => {
                                    setSelectedGenerated((previous) => {
                                      const next = new Map(previous);
                                      if (next.has(item.executionId)) next.delete(item.executionId);
                                      else next.set(item.executionId, item);
                                      return next;
                                    });
                                  }}
                                />
                              </td>
                              {benchmarkCaseColumns.map((column) => {
                                const value = benchmarkPresentationText(
                                  benchmarkPresentationValue(item, column.path),
                                  { format: column.format },
                                );
                                return (
                                  <td
                                    key={column.path}
                                    style={{
                                      ...TD,
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                      width: column.width,
                                      minWidth: column.width,
                                      ...(column.type === 'code'
                                        ? { fontFamily: 'var(--font-mono, monospace)' }
                                        : {}),
                                      ...(column.type === 'number'
                                        ? { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
                                        : {}),
                                    }}
                                    title={value}
                                  >
                                    {truncateBenchmarkText(value, column.truncate)}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )
                ) : (
                  generationCases.map((c) => (
                    <label
                      key={c.executionId}
                      style={{
                        display: 'flex',
                        gap: 10,
                        padding: '10px 12px',
                        borderBottom: '1px solid var(--border)',
                        cursor: 'pointer',
                        background: selectedGenerated.has(c.executionId) ? 'var(--primary-subtle)' : 'transparent',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedGenerated.has(c.executionId)}
                        onChange={() => {
                          setSelectedGenerated((prev) => {
                            const next = new Map(prev);
                            if (next.has(c.executionId)) next.delete(c.executionId);
                            else next.set(c.executionId, c);
                            return next;
                          });
                        }}
                      />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>
                          {isReliabilityDataset
                            ? formatReliabilityFaultTypeFromCaseValues(c.values, {
                                faultId: c.faultInjectionType,
                              })
                              || (c.faultInjectionType && faultModeLabels.get(c.faultInjectionType))
                              || c.faultInjectionType
                              || '未指定故障'
                            : truncate(c.input, 120)}
                        </div>
                        {isReliabilityDataset && (
                          <div style={{ fontSize: 11, color: 'var(--foreground-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.input || '（无输入）'}
                          </div>
                        )}
                      </span>
                    </label>
                  ))
                )}
              </div>
                </>
              )}
              {footer({ nextDisabled: !step2Valid, nextLabel: '下一步：预期答案 →' })}
            </div>
          </div>
        )}

        {step === 2 && expType === 'single' && traceMode === 'existing' && (
          <div style={PANEL}>
            <div style={{ ...PANEL_B, paddingBottom: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 4 }}>选择 Trace 来源</div>
              <div style={{ fontSize: 12, color: 'var(--foreground-muted)', marginBottom: 12 }}>
                {skillPreset === 'use-case'
                  ? '从该 Agent 已执行的 Trace 中选择评测样本，直接评估已有执行记录。'
                  : '从该 Agent 已执行的 Trace 中选择评测样本，自动监听和筛选逻辑保持不变。'}
              </div>
              <div style={{ display: 'inline-flex', gap: 4, padding: 4, border: '1px solid var(--border)', borderRadius: 10, marginBottom: 12 }}>
                <button type="button" style={{ ...BTN_PRIMARY, height: 30 }} onClick={() => setTraceMode('existing')}>选择 Trace</button>
                <button
                  type="button"
                  disabled={!selectedDataset}
                  title={!selectedDataset ? '请先在第一步选择数据集' : targetOptions.length === 0 ? '查看生成 Trace 不可用原因' : '按数据集 Case 生成 Trace'}
                  style={{ ...BTN_GHOST, height: 30, opacity: !selectedDataset ? 0.45 : 1, cursor: !selectedDataset ? 'not-allowed' : 'pointer' }}
                  onClick={() => {
                    if (selectedDataset) {
                      setTraceMode('generate');
                      setWatchMode(false);
                    }
                  }}
                >
                  生成 Trace
                </button>
              </div>
              {skillPreset === 'skill-ab' && (
                <div style={{ maxWidth: 360, marginBottom: 12 }}>
                  <p className="mb-2 text-sm text-foreground-secondary">已有 Trace 仅提供输入样本；A/B 两侧仍需在所选主机上重新执行。</p>
                  <label style={FIELDLBL}>运行主机 IP *</label>
                  <select style={INPUT} value={effectiveTargetKey} onChange={(event) => { setSelectedTargetKey(event.target.value); setGenModel(''); }}>
                    {targetOptions.map((target) => <option key={`${target.workerId}::${target.platform}`} value={`${target.workerId}::${target.platform}`}>{executionTargetLabel(target)}</option>)}
                  </select>
                  {skillTargetError && <p className="text-sm text-error">{skillTargetError}</p>}
                  <label htmlFor="ab-existing-runtime-model" style={FIELDLBL}>运行模型 *</label>
                  <RuntimeModelSelect id="ab-existing-runtime-model" models={selectedTarget?.models} value={genModel} onChange={setGenModel} />
                  <AgentTimeoutField
                    value={agentTimeoutInput}
                    valid={agentTimeoutValid}
                    preset={skillPreset}
                    onChange={setAgentTimeoutInput}
                  />
                </div>
              )}
              {multiTurnModeError && <p role="alert" className="mb-3 text-sm text-error">{multiTurnModeError}</p>}
            </div>
            <label style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '11px 13px', marginBottom: 12,
              borderRadius: 10, border: `1px solid ${watchMode ? 'var(--primary)' : 'var(--border)'}`,
              background: watchMode ? 'var(--primary-subtle)' : 'var(--card-bg)', cursor: 'pointer',
            }}>
              <input type="checkbox" checked={watchMode} onChange={(e) => setWatchMode(e.target.checked)} />
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--foreground)' }}>监听模式</span>
              <span style={{ fontSize: 12, color: 'var(--foreground-secondary)', lineHeight: 1.5 }}>
                自动评测「{displayAgentName || '该 Agent'}」在监听开启后开始、且状态为已完成的 Trace；未上报开始时间时，以首次入库时间为准。下方已有 Trace 可选，可 0 条起步。
                <span style={{ color: 'var(--foreground-muted)' }}>（监听 trace 无逐条预期输出或数据集输入，第 ④ 步带相关依赖的评估器不可选）</span>
              </span>
            </label>
            <div style={PANEL_H}>
              <span style={{ fontSize: 12, color: 'var(--foreground-muted)' }}>Agent：</span>
              <span style={{ ...CHIP_MUT, color: 'var(--foreground)', fontWeight: 700 }}>{displayAgentName}</span>
              <span style={{ flex: 1 }} />
              {total > traces.length && (
                <button
                  style={{ ...BTN_OUTLINE_SM, opacity: selectingAll ? 0.6 : 1 }}
                  disabled={selectingAll}
                  onClick={selectAllPages}
                  title={total > SELECT_ALL_CAP ? `跨页全选，最多 ${SELECT_ALL_CAP} 条（共 ${total} 条）` : '选中全部页的 trace'}
                >
                  {selectingAll ? '选择中…' : `选择全部 ${Math.min(total, SELECT_ALL_CAP)} 条`}
                </button>
              )}
            </div>

            {traceLoadError && <div role="alert" style={{ padding: '10px 14px', fontSize: 12, color: 'var(--error)' }}>{traceLoadError}</div>}
            <div style={{
              display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
              padding: '10px 14px', borderBottom: '1px solid var(--border)',
              background: 'var(--background-secondary)',
            }}>
              <div style={{ position: 'relative', flex: '1 1 280px', maxWidth: 440 }}>
                <Search
                  size={15}
                  style={{ position: 'absolute', left: 10, top: 9, color: 'var(--foreground-muted)', pointerEvents: 'none' }}
                />
                <input
                  style={{ ...INPUT, height: 32, paddingLeft: 32, paddingRight: traceSearchDraft ? 32 : 10 }}
                  value={traceSearchDraft}
                  maxLength={200}
                  placeholder="模糊搜索 Trace ID 或任务输入…"
                  onChange={(e) => setTraceSearchDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setTraceSearch(traceSearchDraft.trim());
                  }}
                />
                {traceSearchDraft && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => {
                      setTraceSearchDraft('');
                      setTraceSearch('');
                    }}
                    style={{
                      position: 'absolute', right: 7, top: 6, width: 20, height: 20,
                      display: 'grid', placeItems: 'center', border: 'none', background: 'none',
                      color: 'var(--foreground-muted)', cursor: 'pointer',
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              <Popover open={customTimeOpen} onOpenChange={setCustomTimeOpen}>
                <PopoverTrigger asChild>
                  <button type="button" style={{ ...BTN_OUTLINE_SM, height: 32, gap: 7 }}>
                    {timeLabel}
                    <ChevronDown size={13} />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80" style={{ padding: 8 }}>
                  <div style={{ maxHeight: 230, overflowY: 'auto' }}>
                    {[{ value: 'all' as const, label: '全部时间' }, ...TIME_PRESETS].map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() => {
                          setTimePreset(item.value);
                          setTimePresetAppliedAt(Date.now());
                          setCustomTimeOpen(false);
                        }}
                        style={{
                          width: '100%', display: 'flex', alignItems: 'center', gap: 8,
                          padding: '7px 9px', border: 'none', borderRadius: 6, cursor: 'pointer',
                          background: timePreset === item.value ? 'var(--primary-subtle)' : 'transparent',
                          color: timePreset === item.value ? 'var(--primary)' : 'var(--foreground)',
                          textAlign: 'left', fontSize: 12,
                        }}
                      >
                        <span style={{ width: 31, color: 'var(--foreground-muted)', fontSize: 10.5 }}>
                          {item.value === 'all' ? '∞' : item.value}
                        </span>
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ height: 1, background: 'var(--border)', margin: '7px 0 10px' }} />
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground)', marginBottom: 7 }}>自定义时间</div>
                  <label style={{ ...FIELDLBL, marginBottom: 4 }}>开始时间</label>
                  <input
                    type="datetime-local"
                    style={{ ...INPUT, height: 30, marginBottom: 8, fontSize: 11.5 }}
                    value={customFromDraft}
                    onChange={(e) => setCustomFromDraft(e.target.value)}
                  />
                  <label style={{ ...FIELDLBL, marginBottom: 4 }}>结束时间</label>
                  <input
                    type="datetime-local"
                    style={{ ...INPUT, height: 30, marginBottom: 10, fontSize: 11.5 }}
                    value={customToDraft}
                    onChange={(e) => setCustomToDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!customRangeValid}
                    style={{ ...BTN_PRIMARY, width: '100%', height: 30, opacity: customRangeValid ? 1 : 0.45 }}
                    onClick={applyCustomRange}
                  >
                    应用自定义时间
                  </button>
                </PopoverContent>
              </Popover>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" style={{ ...BTN_OUTLINE_SM, height: 32, gap: 7, maxWidth: 220 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{tagFilterLabel}</span>
                    <ChevronDown size={13} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-72 max-h-80 overflow-y-auto">
                  <DropdownMenuLabel>同时包含全部所选标签（AND，最多 {MAX_TRACE_TAG_FILTERS} 个）</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>版本标签</DropdownMenuLabel>
                  {versionTags.length === 0
                    ? <DropdownMenuLabel>暂无版本标签</DropdownMenuLabel>
                    : versionTags.map((tag) => (
                        <DropdownMenuCheckboxItem
                          key={tag.id}
                          checked={selectedTagIds.has(tag.id)}
                          disabled={!selectedTagIds.has(tag.id) && selectedTagIds.size >= MAX_TRACE_TAG_FILTERS}
                          onCheckedChange={() => toggleTagFilter(tag.id)}
                          onSelect={(event) => event.preventDefault()}
                        >
                          <span style={{ width: 7, height: 7, borderRadius: '50%', background: tag.color, flexShrink: 0 }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{tag.name}</span>
                        </DropdownMenuCheckboxItem>
                      ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>业务标签</DropdownMenuLabel>
                  {businessTags.length === 0
                    ? <DropdownMenuLabel>暂无业务标签</DropdownMenuLabel>
                    : businessTags.map((tag) => (
                        <DropdownMenuCheckboxItem
                          key={tag.id}
                          checked={selectedTagIds.has(tag.id)}
                          disabled={!selectedTagIds.has(tag.id) && selectedTagIds.size >= MAX_TRACE_TAG_FILTERS}
                          onCheckedChange={() => toggleTagFilter(tag.id)}
                          onSelect={(event) => event.preventDefault()}
                        >
                          <span style={{ width: 7, height: 7, borderRadius: '50%', background: tag.color, flexShrink: 0 }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{tag.name}</span>
                        </DropdownMenuCheckboxItem>
                      ))}
                  {selectedTagIds.size > 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <button
                        type="button"
                        onClick={() => setSelectedTagIds(new Set())}
                        style={{
                          width: '100%', border: 'none', borderRadius: 5, padding: '6px 8px',
                          background: 'transparent', color: 'var(--foreground-secondary)',
                          fontSize: 11.5, textAlign: 'left', cursor: 'pointer',
                        }}
                      >
                        清除标签筛选
                      </button>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>

              {hasActiveTraceFilters && (
                <button type="button" style={{ ...BTN_GHOST, height: 32, padding: '0 8px' }} onClick={resetTraceFilters}>
                  重置筛选
                </button>
              )}
              <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--foreground-muted)' }}>
                找到 {total} 条{watchMode ? ' · 筛选仅影响已有 Trace' : ''}
              </span>
            </div>

            {selected.size > 0 && (
              <div style={{
                margin: '10px 14px', border: '1px solid var(--border)', borderRadius: 10,
                background: 'var(--card-bg)', overflow: 'hidden',
              }}>
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                  padding: '8px 10px', borderBottom: '1px solid var(--border)',
                  background: 'var(--background-secondary)',
                }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--foreground)' }}>已选 Trace</span>
                  <span style={{ ...CHIP_MUT, color: 'var(--primary)' }}>{selected.size} 条</span>
                  <span style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>跨搜索、跨分页持续保留</span>
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    style={{ ...BTN_GHOST, height: 26, padding: '0 8px' }}
                    onClick={() => setSelected(new Map())}
                  >
                    清空已选
                  </button>
                </div>
                <div style={{ maxHeight: 112, overflowY: 'auto' }}>
                  {selectedList.map((item, index) => (
                    <div
                      key={item.executionId}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '7px 10px',
                        borderTop: index === 0 ? 'none' : '1px solid var(--border)',
                      }}
                    >
                      <span
                        title={item.taskId || item.executionId}
                        style={{
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          flex: '0 1 190px',
                          fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 11,
                          color: 'var(--foreground-secondary)',
                        }}
                      >
                        {item.taskId || item.executionId}
                      </span>
                      <span
                        title={item.input || '无任务输入'}
                        style={{
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          flex: '1 1 220px',
                          fontSize: 11.5, color: item.input ? 'var(--foreground)' : 'var(--foreground-muted)',
                        }}
                      >
                        {item.input || '无任务输入'}
                      </span>
                      <button
                        type="button"
                        aria-label={`移除 Trace ${item.taskId || item.executionId}`}
                        title="从已选 Trace 中移除"
                        style={{ ...BTN_GHOST, height: 24, padding: '0 6px', marginLeft: 'auto', color: 'var(--foreground-muted)' }}
                        onClick={() => removeSelectedTrace(item.executionId)}
                      >
                        <X size={13} />
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ maxHeight: 'min(42vh, 420px)', overflow: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1080 }}>
                <thead>
                  <tr>
                    <th style={{ ...STICKY_TH, width: 36 }}>
                      <input
                        type="checkbox"
                        checked={pageAllSelected}
                        ref={(el) => { if (el) el.indeterminate = !pageAllSelected && pageSomeSelected; }}
                        onChange={togglePageAll}
                        disabled={traces.length === 0}
                        title={pageAllSelected ? '取消选择本页' : '全选本页'}
                        style={{ cursor: traces.length ? 'pointer' : 'not-allowed' }}
                      />
                    </th>
                    <th style={STICKY_TH}>Trace ID</th>
                    <th style={STICKY_TH}>任务输入</th>
                    <th style={{ ...STICKY_TH, textAlign: 'right' }}>耗时</th>
                    <th style={{ ...STICKY_TH, textAlign: 'right' }}>Token</th>
                    <th style={STICKY_TH}>时间</th>
                  </tr>
                </thead>
                <tbody>
                  {tracesLoading ? (
                    <tr><td colSpan={6} style={{ ...TD, borderBottom: 'none', textAlign: 'center', color: 'var(--foreground-muted)' }}>加载中…</td></tr>
                  ) : traces.length === 0 ? (
                    <tr><td colSpan={6} style={{ ...TD, borderBottom: 'none', textAlign: 'center', color: 'var(--foreground-muted)' }}>
                      {traceLoadError ? 'Trace 加载失败，请查看上方提示' : emptyTraceMessage}
                    </td></tr>
                  ) : traces.map((t, i) => {
                    const last = i === traces.length - 1;
                    const td: React.CSSProperties = last ? { ...TD, borderBottom: 'none' } : TD;
                    return (
                      <tr
                        key={t.id}
                        onClick={() => toggleTrace(t)}
                        style={{ cursor: 'pointer', background: selected.has(t.id) ? 'var(--primary-subtle)' : 'transparent' }}
                      >
                        <td style={td}>
                          <input type="checkbox" readOnly checked={selected.has(t.id)} style={{ cursor: 'pointer' }} />
                        </td>
                        <td style={{ ...td, fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 11, whiteSpace: 'nowrap' }}>
                          {truncate(publicTraceId(t.taskId || t.id), 18)}
                        </td>
                        <td style={{ ...td, maxWidth: 320, color: 'var(--foreground)' }}>{truncate(t.query, 60)}</td>
                        <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                          {t.latency != null ? `${t.latency.toFixed(1)}s` : '—'}
                        </td>
                        <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {t.tokens != null ? t.tokens.toLocaleString() : '—'}
                        </td>
                        <td style={{ ...td, color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>
                          {new Date(t.timestamp).toLocaleString('zh-CN', { hour12: false })}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* 分页条 */}
            <div style={{
              display: 'flex', alignItems: 'center', gap: 4, padding: '9px 14px',
              borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--foreground-muted)', flexWrap: 'wrap',
            }}>
              共 {total} 条 · 每页 {PAGE_SIZE}
              <span style={{ flex: 1 }} />
              <button
                style={{ ...PAGER_BTN, opacity: page <= 1 || tracesLoading ? 0.4 : 1, cursor: page <= 1 || tracesLoading ? 'not-allowed' : 'pointer' }}
                disabled={page <= 1 || tracesLoading}
                onClick={() => loadTraces(page - 1)}
              >
                ‹
              </button>
              {pageNumbers(page, totalPages).map((p, i) => p === '…' ? (
                <span key={`d${i}`} style={{ padding: '0 2px' }}>…</span>
              ) : (
                <button
                  key={p}
                  disabled={tracesLoading}
                  onClick={() => p !== page && loadTraces(p)}
                  style={p === page
                    ? { ...PAGER_BTN, background: 'var(--primary)', border: '1px solid var(--primary)', color: '#fff' }
                    : PAGER_BTN}
                >
                  {p}
                </button>
              ))}
              <button
                style={{ ...PAGER_BTN, opacity: page >= totalPages || tracesLoading ? 0.4 : 1, cursor: page >= totalPages || tracesLoading ? 'not-allowed' : 'pointer' }}
                disabled={page >= totalPages || tracesLoading}
                onClick={() => loadTraces(page + 1)}
              >
                ›
              </button>
            </div>

            <div style={{ ...PANEL_B, paddingTop: 0 }}>
              {footer({ nextDisabled: !step2Valid })}
            </div>
          </div>
        )}

        {step === 3 && expType === 'single' && traceMode === 'generate' && isBenchmarkDataset && (
          <div style={PANEL}>
            <div style={PANEL_B}>
              <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 4 }}>
                {reliabilityPreviewSlots ? '确认待运行 Case' : '确认评测契约'}
              </div>
              {reliabilityPreviewSlots && <div style={{ fontSize: 12, marginBottom: 8 }}>
                {selectedList.length} 道题 · 共 {benchmarkPreviewRows.length} 次运行
              </div>}
              <div style={{ fontSize: 12, color: 'var(--foreground-secondary)', marginBottom: 12, lineHeight: 1.6 }}>
                {benchmarkReferencePanel.description}
              </div>
              <div style={{ padding: '12px 14px', border: '1px solid var(--primary-subtle-border)', borderRadius: 10, background: 'var(--primary-subtle)', marginBottom: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <b style={{ fontSize: 12.5, color: 'var(--primary)' }}>{benchmarkReferencePanel.title}</b>
                  <span style={CHIP_MUT}>数据集绑定</span>
                  <span style={CHIP_MUT}>只读</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--foreground-secondary)', lineHeight: 1.65 }}>
                  Agent 只接收公开 Case；隐藏字段由对应 Benchmark Evaluator 使用。
                </div>
              </div>
              <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'auto', maxHeight: 420 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
                  <thead><tr>
                    {benchmarkReferencePanel.columns.map((column) => (
                      <th
                        key={column.path}
                        title={column.description}
                        style={{ ...STICKY_TH, width: column.width, minWidth: column.width }}
                      >
                        {column.label}
                      </th>
                    ))}
                    {reliabilityPreviewSlots && <th style={STICKY_TH}>扰动方式</th>}
                    <th style={STICKY_TH}>参考契约</th>
                  </tr></thead>
                  <tbody>
                    {benchmarkPreviewRows.map(({ item, slot }) => (
                      <tr key={slot ? `${item.executionId}:${slot.condition}:${slot.repeat}` : item.executionId}>
                        {benchmarkReferencePanel.columns.map((column) => {
                          const value = benchmarkPresentationText(
                            benchmarkPresentationValue(item, column.path),
                            { format: column.format },
                          );
                          return (
                            <td
                              key={column.path}
                              style={{
                                ...TD,
                                width: column.width,
                                minWidth: column.width,
                                ...(column.type === 'code'
                                  ? { fontFamily: 'var(--font-mono, monospace)' }
                                  : {}),
                                ...(column.type === 'number'
                                  ? { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
                                  : {}),
                              }}
                            >
                              {truncateBenchmarkText(value, column.truncate)}
                            </td>
                          );
                        })}
                        {slot && (
                          <td style={TD}>{reliabilityConditionLabel(slot.condition, slot.repeat)}</td>
                        )}
                        <td style={TD}><span style={{ ...CHIP, color: 'var(--success)', background: 'var(--success-subtle)' }}>已内置 · 内容隐藏</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {footer({})}
            </div>
          </div>
        )}

        {step === 3 && expType === 'single' && traceMode === 'generate' && !isBenchmarkDataset && (
          <div style={PANEL}>
            <div style={PANEL_B}>
              <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 4 }}>检查数据集预期答案</div>
              <div style={{ fontSize: 12, color: 'var(--foreground-secondary)', marginBottom: 12, lineHeight: 1.6 }}>
                Trace 尚未生成，本步骤只检查所选数据集 Case 的预期答案{isReliabilityDataset ? '与故障元数据' : '和评估上下文'}；开始实验后再生成实际输出。
              </div>
              <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--background-secondary)', marginBottom: 12, fontSize: 12 }}>
                <b>数据集预期答案覆盖 {annotated} / {selectedList.length}</b>
                <span style={{ marginLeft: 8, color: 'var(--foreground-muted)' }}>
                  {annotated === selectedList.length ? '覆盖完整' : '缺失预期答案的 Case 仍可执行，但依赖预期输出的评估器可能不可用'}
                </span>
              </div>
              <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'auto', maxHeight: 420 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 820 }}>
                  <thead><tr>
                    <th style={STICKY_TH}>任务输入</th>
                    {isReliabilityDataset && <th style={STICKY_TH}>故障注入类型</th>}
                    <th style={STICKY_TH}>预期答案</th>
                    <th style={STICKY_TH}>状态</th>
                  </tr></thead>
                  <tbody>
                    {selectedList.map((item) => (
                      <tr key={item.executionId}>
                        <td style={{ ...TD, color: 'var(--foreground)', maxWidth: 320 }}>{truncate(item.input, 90)}<ConversationRulesPreview item={item} /></td>
                        {isReliabilityDataset && (
                          <td style={TD}>{formatReliabilityFaultTypeFromCaseValues(item.values, { faultId: item.faultInjectionType }) || item.faultInjectionType || '—'}</td>
                        )}
                        <td style={{ ...TD, maxWidth: 360 }}>{truncate(item.referenceOutput, 110)}</td>
                        <td style={TD}>
                          <span style={item.referenceOutput
                            ? { ...CHIP, background: 'var(--success-subtle)', color: 'var(--success)', border: '1px solid var(--success-subtle-border)' }
                            : CHIP_MUT}>
                            {item.referenceOutput ? '数据集已提供' : '未标注'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div style={{ fontSize: 11, color: 'var(--foreground-muted)', marginTop: 10 }}>
                这里展示的是本次实验的数据集快照，不回写原数据集。
              </div>
              {footer({})}
            </div>
          </div>
        )}

        {step === 3 && (expType === 'llm' || traceMode === 'existing') && (
          <div style={PANEL}>
            <div style={PANEL_H}>
              <span style={{ fontSize: 12, color: 'var(--foreground-secondary)', flex: 1, minWidth: 260, lineHeight: 1.6 }}>
                {isReliabilityDataset
                  ? '已按任务输入从内置可靠性数据集自动导入预期答案与故障元数据；未匹配条目仍可手工标注。'
                  : 'Trace 任务输入包含数据集输入时，可导入预期输出和 Tool/Skill 目录；目录不会从 trace 的已调用集合反推。依赖相应数据的评估器会在第 ④ 步门控。'}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 200 }}>
                <span style={{ flex: 1, height: 7, borderRadius: 4, background: 'var(--background-secondary)', overflow: 'hidden' }}>
                  <span style={{
                    display: 'block', height: '100%', borderRadius: 4, background: 'var(--primary)',
                    width: `${selectedList.length > 0 ? Math.round((annotated / selectedList.length) * 100) : 0}%`,
                    transition: 'width 0.2s',
                  }} />
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>
                  参考 <b style={{ color: 'var(--primary)' }}>{annotated}</b> · Tool/Skill 目录 <b style={{ color: 'var(--primary)' }}>{capabilityCatalogAnnotated}</b>/{selectedList.length}
                </span>
              </span>
              <span style={{ display: 'flex', gap: 8 }}>
                {!isReliabilityDataset && (
                  <button style={BTN_OUTLINE_SM} onClick={openImport} title="Trace 任务输入包含数据集输入时回填；已标注的条目跳过">
                    📥 从数据集导入匹配
                  </button>
                )}
                <button
                  style={{ ...BTN_OUTLINE_SM, opacity: persistable > 0 ? 1 : 0.5, cursor: persistable > 0 ? 'pointer' : 'not-allowed' }}
                  disabled={persistable === 0}
                  onClick={() => { setDatasetHint(''); setDatasetName(''); setSaveOpen(true); }}
                  title={persistable > 0 ? '把预期输出和 Tool/Skill 目录沉淀为评测数据集' : '尚无可保存的 case 上下文'}
                >
                  💾 存为数据集
                </button>
              </span>
            </div>

            <div style={PANEL_B}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {selectedList.map((c) => {
                  const open = expandedCase === c.executionId;
                  return (
                    <div key={c.executionId} style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 13px' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 2, color: 'var(--foreground)' }}>
                            {truncate(c.input, 70)}
                          </div>
                          <ConversationRulesPreview item={c} />
                          <div style={{ fontSize: 11, color: 'var(--foreground-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            实际输出：{truncate(c.actualOutput, 90)}
                          </div>
                          {c.referenceOutput && !open && (
                            <div style={{ fontSize: 11, color: 'var(--success)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 2 }}>
                              预期输出：{truncate(c.referenceOutput, 90)}
                            </div>
                          )}
                          {referenceOverrideNotice(c)}
                        </div>
                        <span style={c.referenceOutput
                          ? { ...CHIP, background: 'var(--success-subtle)', color: 'var(--success)', border: '1px solid var(--success-subtle-border)' }
                          : CHIP_MUT}>
                          {c.referenceOutput ? '已标注' : '未标注'}
                        </span>
                        <span style={c.evaluatorContext
                          ? { ...CHIP, background: 'var(--success-subtle)', color: 'var(--success)', border: '1px solid var(--success-subtle-border)' }
                          : CHIP_MUT}>
                          {c.evaluatorContext
                            ? `Tool ${c.evaluatorContext.availableTools.length} · Skill ${c.evaluatorContext.availableSkills?.length ?? 0}`
                            : '无 Tool/Skill 目录'}
                        </span>
                        <button
                          style={BTN_OUTLINE_SM}
                          onClick={() => {
                            if (open) {
                              setExpandedCase(null);
                            } else {
                              setExpandedCase(c.executionId);
                              // 预填：已有预期输出 > 实际输出
                              setDraftRef(c.referenceOutput ?? c.actualOutput);
                            }
                          }}
                        >
                          {open ? '收起' : '✏️ 标注'}
                        </button>
                      </div>
                      {open && (
                        <div style={{ padding: '0 13px 12px', borderTop: '1px solid var(--border)', background: 'var(--background-secondary)' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0 7px' }}>
                            <label style={{ ...FIELDLBL, marginBottom: 0 }}>预期输出</label>
                            <span style={{ flex: 1 }} />
                            <button
                              style={{ ...BTN_OUTLINE_SM, height: 22, fontSize: 10.5 }}
                              onClick={() => setDraftRef(c.actualOutput)}
                            >
                              预填实际输出
                            </button>
                          </div>
                          <textarea
                            style={{ ...INPUT, height: 'auto', minHeight: 96, padding: '8px 10px', fontSize: 12.5, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.6 }}
                            value={draftRef}
                            onChange={(e) => setDraftRef(e.target.value)}
                          />
                          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                            <button
                              style={{ ...BTN_PRIMARY, height: 26, padding: '0 11px', fontSize: 11.5 }}
                              onClick={() => {
                                setReference(c.executionId, draftRef);
                                setExpandedCase(null);
                              }}
                            >
                              保存
                            </button>
                            <button
                              style={BTN_OUTLINE_SM}
                              onClick={() => {
                                setReference(c.executionId, null);
                                setExpandedCase(null);
                              }}
                            >
                              清除标注
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {footer({})}
            </div>
          </div>
        )}

        {step === 4 && (
          <div style={PANEL}>
            <div style={PANEL_B}>
              <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 4 }}>评估器与执行</div>
              <div style={{ fontSize: 12, color: 'var(--foreground-muted)', marginBottom: 12 }}>
                确认 Trace 来源与运行范围，再选择本次实验使用的评估器。
              </div>
              <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 1, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden',
                background: 'var(--border)', marginBottom: 14,
              }}>
                {[
                  ['实验', name || '未命名'],
                  ['Agent', displayAgentName || '—'],
                  ['数据集', selectedDataset ? datasetSummaryName : '未选择'],
                  [isBenchmarkDataset ? '作答范围' : 'Trace 来源', expType === 'llm'
                    ? `自动配对 · A=${groupAValue || '—'} / B=${groupBValue || '—'}`
                    : traceMode === 'generate'
                      ? `${isBenchmarkDataset ? '生成作答' : '生成 Trace'} · ${selectedGenerated.size} 个 Case`
                      : `选择 Trace · ${selected.size} 条${watchMode ? ' · 自动监听' : ''}`],
                  ['预期答案', isBenchmarkDataset ? '评测契约 · 内容隐藏' : `${annotated} / ${selectedList.length}`],
                  ...(expType === 'single' && traceMode === 'generate' ? [[
                    '主机 / 模型',
                    isBenchmarkDataset
                      ? `${selectedTarget?.host || '—'} / ${genModel || '平台默认'}`
                      : `${selectedTarget?.host || '—'} · ${selectedTarget?.platform || '—'} / ${genModel || '平台默认'}`,
                  ]] : []),
                  ...(executionConcurrencyRequired ? [['执行并发', `${executionConcurrency} 个 Case`]] : []),
                  ...(runtimeState.active && runtimeParameterEditorVisible ? [[`${runtimeState.definition?.displayName} 运行参数`, summarizeOptions(runtimeState.definition, runtimeState.agentOptions)]] : []),
                  ...(agentTimeoutRequired ? [[
                    'Agent 单次执行上限',
                    skillPreset === 'skill-ab'
                      ? `${agentTimeoutSeconds} 秒（A、B 每侧每次执行）`
                      : `${agentTimeoutSeconds} 秒（每个 Case）`,
                  ]] : []),
                ].map(([label, value]) => (
                  <div key={label} style={{ padding: '10px 12px', background: 'var(--background-secondary)' }}>
                    <div style={{ fontSize: 10, color: 'var(--foreground-muted)', marginBottom: 3 }}>{label}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--foreground)', overflowWrap: 'anywhere', maxHeight: 180, overflow: 'auto' }}>{value}</div>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 12, color: 'var(--foreground-secondary)', marginBottom: 12, lineHeight: 1.6 }}>
                {reliabilityMode
                  ? '可靠性评测自动使用当前数据集的默认评估器。'
                  : '为本次实验挑选评估器（可多选）。依赖预期输出、数据集输入或 Tool/Skill 目录的评估器要求所有已选 case 满足对应前置条件。'}
              </div>
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <Input className="max-w-sm" type="search" aria-label="搜索评估器" placeholder="搜索评估器名称或描述……"
                  value={evaluatorSearch} onChange={(event) => { setEvaluatorSearch(event.target.value); setEvaluatorPage(1); }} />
                <label className="flex items-center gap-2 text-xs">来源
                  <select value={evaluatorSource} style={{ ...INPUT, width: 'auto' }} aria-label="评估器来源"
                    onChange={(event) => { setEvaluatorSource(event.target.value as EvaluatorSourceFilter); setEvaluatorPage(1); }}>
                    <option value="all">全部来源</option><option value="preset">内置</option><option value="custom">自定义</option>
                    {isBenchmarkDataset && <option value="benchmark">Benchmark</option>}
                  </select>
                </label>
                <span className="ml-auto text-xs" style={{ color: 'var(--foreground-muted)' }}>已选 {selectedEvaluators.size} 个</span>
              </div>
              {!filteredEvaluators.length && <p className="py-4 text-sm" style={{ color: 'var(--foreground-muted)' }}>未找到匹配的评估器</p>}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 10 }}>
                {visibleEvaluators.map((card) => {
                  const meta = getEvaluatorMeta(card);
                  const isBoundBenchmarkEvaluator = isBenchmarkDataset && card.id === benchmarkEvaluatorId;
                  const lockedByReliability = reliabilityMode && !isBoundBenchmarkEvaluator;
                  // 监听模式的新 trace 没有逐条预期输出或 Tool/Skill 目录，带前置条件的评估器不可用。
                  const gate = lockedByReliability
                    ? { usable: false, reason: '可靠性评测只使用当前数据集的默认评估器' }
                    : RELIABILITY_EVALUATOR_IDS.has(card.id) && !isReliabilityDataset
                    ? { usable: false, reason: '该评估器仅适用于可靠性数据集' }
                    : isBenchmarkDataset && meta.requires.includes('reference')
                    ? { usable: false, reason: 'Benchmark 隐藏评测契约不会作为普通预期输出提供' }
                    : watchMode && meta.requires.length > 0
                    ? { usable: false, reason: '监听模式下新 trace 不携带评估器所需的逐条上下文' }
                    : gateEvaluator(card.id, meta, gateCases, Array.from(selectedEvaluators));
                  const checked = selectedEvaluators.has(card.id);
                  const configurableId = isConfigurableTextEvaluatorId(card.id) ? card.id : null;
                  const configSummary = configurableId
                    ? summarizeEvaluatorRunConfig(configurableId, evaluatorConfigs[configurableId])
                    : null;
                  return (
                    <div
                      key={card.id}
                      aria-disabled={!gate.usable || isBoundBenchmarkEvaluator || undefined}
                      title={gate.usable ? undefined : (expType === 'llm' ? undefined : gate.reason)}
                      onClick={() => gate.usable && !isBoundBenchmarkEvaluator && toggleEvaluator(card.id)}
                      style={{
                        border: `1px solid ${checked ? 'var(--primary)' : 'var(--border)'}`,
                        borderRadius: 11, padding: '13px 15px',
                        background: checked ? 'var(--primary-subtle)' : 'var(--card-bg)',
                        boxShadow: checked ? '0 8px 24px var(--shadow-primary)' : 'none',
                        opacity: gate.usable ? 1 : 0.55,
                        cursor: gate.usable && !isBoundBenchmarkEvaluator ? 'pointer' : gate.usable ? 'default' : 'not-allowed',
                        transition: 'all 0.12s',
                      }}
                    >
                      {/* 对比模式：门控失败显示内联警告块（G12 仅对比模式；单组保持 tooltip） */}
                      {expType === 'llm' && !gate.usable && gate.reason && (
                        <div style={{ marginBottom: 8, padding: '6px 10px', borderRadius: 6, background: 'var(--warning-subtle)', border: '1px solid var(--warning-subtle-border)', color: 'var(--warning)', fontSize: 11 }}>
                          ⚠ {gate.reason}
                        </div>
                      )}
                      {isBenchmarkDataset && !lockedByReliability && !gate.usable && gate.reason && (
                        <div style={{ marginBottom: 8, padding: '6px 10px', borderRadius: 6, background: 'var(--warning-subtle)', border: '1px solid var(--warning-subtle-border)', color: 'var(--warning)', fontSize: 11 }}>
                          {gate.reason}
                        </div>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{
                          fontSize: 13, fontWeight: 800, flex: 1, minWidth: 0,
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          color: checked ? 'var(--primary)' : 'var(--foreground)',
                        }}>
                          {card.name}
                        </span>
                        <span style={{
                          width: 15, height: 15, borderRadius: 4, flexShrink: 0,
                          display: 'inline-grid', placeItems: 'center',
                          border: `1.5px solid ${checked ? 'var(--primary)' : 'var(--border-dark)'}`,
                          background: checked ? 'var(--primary)' : 'transparent',
                          color: '#fff',
                        }}>
                          {checked && <CheckMark size={10} />}
                        </span>
                      </div>
                      <div style={{
                        fontSize: 11, color: 'var(--foreground-muted)', marginTop: 5, lineHeight: 1.5,
                        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                        overflow: 'hidden', minHeight: 33,
                      }}>
                        {card.description}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                        {isBoundBenchmarkEvaluator && <span style={{ ...CHIP_MUT, color: 'var(--primary)' }}>自动绑定 · 不可取消</span>}
                        {deriveEvaluatorTags(card).map((tag) => (
                          <span key={tag} style={CHIP_MUT}>{tag}</span>
                        ))}
                      </div>
                      {versionedFlow && !isBenchmarkDataset && checked && !isBoundBenchmarkEvaluator && <div className="mt-3 border-t border-border pt-2" onClick={event => event.stopPropagation()}>
                        <AssetVersionPicker kind="evaluator" businessId={card.id} value={evaluatorVersionIds[card.id]}
                          onError={error => handleVersionError(`evaluator:${card.id}`, error)} onLoad={view => {
                            clearVersionError(`evaluator:${card.id}`);
                            setEvaluatorVersionIds(current => current[card.id] === view.selectedVersion.id ? current : { ...current, [card.id]: view.selectedVersion.id });
                            setEvaluatorVersionCards(current => ({ ...current, [card.id]: view.selectedVersion.content as unknown as EvaluatorCard }));
                          }} />
                      </div>}
                      {configurableId && gate.usable && (
                        <div style={{
                          marginTop: 10, paddingTop: 9, borderTop: '1px solid var(--border)',
                          display: 'flex', alignItems: 'center', gap: 8,
                        }}>
                          <span style={{
                            flex: 1, minWidth: 0, fontSize: 10.5, lineHeight: 1.45,
                            color: checked ? 'var(--foreground-secondary)' : 'var(--foreground-muted)',
                          }}>
                            {configSummary}
                          </span>
                          <button
                            type="button"
                            style={{ ...BTN_OUTLINE_SM, flexShrink: 0 }}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (!checked) setRequestedEvaluators((prev) => new Set(prev).add(card.id));
                              setConfiguringEvaluatorId(configurableId);
                            }}
                          >
                            ⚙ 配置
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {evaluatorPageCount > 1 && <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                <span style={{ color: 'var(--foreground-muted)' }}>共 {filteredEvaluators.length} 个评估器</span>
                <div className="ml-auto flex items-center gap-3">
                  <Button type="button" variant="outline" size="sm" disabled={currentEvaluatorPage === 1} onClick={() => setEvaluatorPage(currentEvaluatorPage - 1)}>上一页</Button>
                  <span aria-live="polite">{currentEvaluatorPage} / {evaluatorPageCount}</span>
                  <Button type="button" variant="outline" size="sm" disabled={currentEvaluatorPage === evaluatorPageCount} onClick={() => setEvaluatorPage(currentEvaluatorPage + 1)}>下一页</Button>
                </div>
              </div>}
              {evaluatorConfigLoaded && <EvaluatorExecutionSettings
                cards={allEvaluators.filter((card) => selectedEvaluators.has(card.id))} capabilities={executionCapabilities}
                value={evaluatorExecutionDraft} onChange={setEvaluatorExecutionDraft} />}
              {(evaluatorLoadError || evaluatorExecutionState.error) && <p role="alert" className="mt-3 text-xs" style={{ color: 'var(--error)' }}>
                {evaluatorLoadError || evaluatorExecutionState.error}
              </p>}
              {skillTargetError && <p role="alert" style={{ color: 'var(--error)', fontSize: 12 }}>{skillTargetError}</p>}
              {benchmarkTargetUnavailable && <p role="alert" className="mt-3 text-sm text-error">已选客户端暂不可用，请返回「配置作答」确认执行客户端。</p>}
              {selectedVersionError && <p role="alert" className="mt-3 text-sm text-error">版本加载失败：{selectedVersionError}。请重新选择对应版本。</p>}
              {submitError && (
                <div style={{ marginTop: 12, fontSize: 12, color: 'var(--error)' }}>{submitError}</div>
              )}

              {footer({
                nextDisabled: selectedEvaluators.size < 1 || submitting || !evaluatorConfigLoaded || Boolean(evaluatorExecutionState.error) || Boolean(skillTargetError) || Boolean(selectedVersionError) || benchmarkTargetUnavailable,
                nextLabel: submitting ? '创建中…' : '🚀 开始实验',
                onNext: submit,
              })}
            </div>
          </div>
        )}

        {configuringEvaluatorId && (
          <TextEvaluatorConfigDialog
            key={configuringEvaluatorId}
            evaluatorId={configuringEvaluatorId}
            configs={evaluatorConfigs}
            onOpenChange={(open) => {
              if (!open) setConfiguringEvaluatorId(null);
            }}
            onSave={(id, config) => {
              setEvaluatorConfigs((prev) => ({ ...prev, [id]: config }));
            }}
          />
        )}

        {/* ③ 从数据集导入：选一个数据集，Trace 输入包含数据集输入时回填 */}
        {importOpen && (
          <div style={MODAL_OV} onClick={(e) => { if (e.target === e.currentTarget) setImportOpen(false); }}>
            <div style={MODAL}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <b style={{ fontSize: 14.5 }}>从数据集导入匹配</b>
                <span style={{ flex: 1 }} />
                <button style={BTN_GHOST} onClick={() => setImportOpen(false)}>✕ 关闭</button>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)', marginBottom: 12, lineHeight: 1.6 }}>
                当<b style={{ color: 'var(--foreground-secondary)' }}>Trace 任务输入包含数据集输入</b>时回填预期输出并保存数据集输入快照；已标注的 case 会跳过，不覆盖人工标注。
              </div>
              {datasets.length === 0 ? (
                <div style={{ padding: 22, textAlign: 'center', fontSize: 12, color: 'var(--foreground-muted)', border: '1px dashed var(--border-dark)', borderRadius: 10 }}>
                  暂无可用数据集
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
                  {datasets.map((ds) => (
                    <button
                      key={ds.id}
                      onClick={() => importFromDataset(ds)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', cursor: 'pointer',
                        border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px',
                        background: 'var(--card-bg)', color: 'var(--foreground)', fontFamily: 'inherit',
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 700, flex: 1 }}>{ds.name}</span>
                      {ds.targetAgent && <span style={CHIP_MUT}>{ds.targetAgent}</span>}
                      <span style={{ fontSize: 10.5, color: 'var(--foreground-muted)' }}>{ds.caseCount ?? (ds.cases ?? []).length} 条</span>
                    </button>
                  ))}
                </div>
              )}
              {datasetHint && (
                <div style={{ marginTop: 12, fontSize: 12, color: 'var(--primary)' }}>{datasetHint}</div>
              )}
            </div>
          </div>
        )}

        {/* ③ 存为数据集：已标注成果沉淀 */}
        {saveOpen && (
          <div style={MODAL_OV} onClick={(e) => { if (e.target === e.currentTarget) setSaveOpen(false); }}>
            <div style={MODAL}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <b style={{ fontSize: 14.5 }}>存为数据集</b>
                <span style={{ flex: 1 }} />
                <button style={BTN_GHOST} onClick={() => setSaveOpen(false)}>✕ 关闭</button>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)', marginBottom: 12, lineHeight: 1.6 }}>
                将 <b style={{ color: 'var(--primary)' }}>{persistable}</b> 条预期输出或 Tool/Skill 目录存为评测数据集，后续实验可直接导入复用。
              </div>
              <label style={FIELDLBL}>数据集名称</label>
              <input
                value={datasetName}
                onChange={(e) => setDatasetName(e.target.value)}
                placeholder={`${name.trim() || '实验'}-预期答案`}
                style={{
                  width: '100%', height: 34, borderRadius: 8, border: '1px solid var(--input-border)',
                  background: 'var(--input-bg)', color: 'var(--foreground)', padding: '0 11px', fontSize: 13, outline: 'none',
                }}
              />
              {datasetHint && (
                <div style={{ marginTop: 12, fontSize: 12, color: datasetHint.startsWith('保存失败') ? 'var(--error)' : 'var(--primary)' }}>
                  {datasetHint}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 9, marginTop: 16 }}>
                <button style={BTN_GHOST} onClick={() => setSaveOpen(false)}>取消</button>
                <button style={{ ...BTN_PRIMARY, opacity: datasetBusy ? 0.6 : 1 }} disabled={datasetBusy} onClick={saveAsDataset}>
                  {datasetBusy ? '保存中…' : '保存数据集'}
                </button>
              </div>
            </div>
          </div>
        )}
        </fieldset>
      </PageContainer>
    </>
  );
}
