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
import { DeleteExperimentButton, PendingExperimentCancellations, isCompletedExperimentCase } from './DeleteExperimentButton';

// 单组实验详情正式版：状态条 → 整体表现（综合均分）→ 评估器分解（单色条 + N/M 计入）
// → Case 明细表 → 实验级评论。
// 聚合口径统一走 src/lib/engine/experiment/detail-agg.ts（有分才入均分，分 = humanScore ?? score）。
import { benchmarkEvaluatorDisplayName } from '@/lib/evaluators/benchmark-evaluator-cards';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useExperimentCasePagination } from '@/lib/client/use-experiment-case-pagination';
import { CASE_PAGE_SIZE_OPTIONS, caseRowId, experimentCaseHref } from '@/lib/engine/experiment/case-navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';

import { AddExperimentCasesDialog } from '@/components/eval/AddExperimentCasesDialog';
import { acceptSkillRunProgress, type SkillRunProgress } from '@/lib/skill-workbench/execution-progress';
import { CaseExecutionProgress } from '@/components/eval/CaseExecutionProgress';
import { acceptBenchmarkProgress } from '@/lib/benchmark/execution-progress';
import { acceptCaseProgress, type CaseExecutionProgress as CaseProgress } from '@/lib/engine/experiment/execution-progress';
import { BenchmarkExecutionProgress } from '@/components/eval/BenchmarkExecutionProgress';
import { ReliabilityEvidenceBadge, ReliabilityFilterBar, ReliabilityPanel, type ReliabilityFilter } from '@/components/eval/ReliabilityPanel';
import { CLASS_COPY, reliabilityConditionLabel } from '@/components/eval/ReliabilityClassPicker';
import type { ReliabilitySummary } from '@/lib/benchmark/reliability-metrics';
import { benchmarkExecutionProgress, isHarborTracePending, type BenchmarkProgressInput, type BenchmarkProgressDetails } from '@/lib/benchmark/execution-progress';
import { EvalComments, filterComments, type EvalCommentRow } from '@/components/eval/EvalComments';
import { ExperimentBaselineTrend } from '@/components/eval/ExperimentBaselineTrend';
import { ExperimentRenameButton } from '@/components/eval/ExperimentRenameButton';
import { displayedExperimentName } from '@/lib/engine/experiment/experiment-name';
import type { AgentOptions, RuntimeDefinition } from '@/lib/engine/experiment/runtime-options';
import { ExperimentAssetVersions } from '@/components/eval/ExperimentAssetVersions';
import { RuntimeParameterSnapshot } from '@/components/eval/RuntimeParameterSnapshot';
import { useEvaluatorLookup } from '@/components/eval/useEvaluatorLookup';
import { ComparisonDetail } from '@/components/eval/ComparisonDetail';
import { AppTopBar } from '@/components/shell/AppTopBar';
import { PageContainer } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth/auth-context';
import { apiFetch } from '@/lib/client/api';
import { caseScore, type EvaluatorBreakdownRow } from '@/lib/engine/experiment/detail-agg';
import {
  summarizeEvaluatorRunConfig,
  type EvaluatorRunConfigMap,
} from '@/lib/evaluators/evaluator-run-config';
import type { ExperimentBaselineTrend as BaselineTrend } from '@/lib/engine/experiment/baseline-trend';
import type {
  BenchmarkPresentation,
  BenchmarkPresentationColumn,
} from '../../../packages/benchmark-protocol/src/contracts';
import {
  benchmarkPresentationText,
  benchmarkPresentationValue,
  truncateBenchmarkText,
} from '@/lib/benchmark/presentation';

interface ExperimentDetail {
  id: string;
  name: string;
  type: string;
  agentName: string;
  status: string;
  scope?: string;
  benchmarkAdapterKey?: string;
  executionConcurrency?: number | null;
  executionAgentOptions?: AgentOptions | null;
  executionParameterDefinition?: RuntimeDefinition | null;
  reusableConfig?: {
    traceSource?: string | null;
    executionTarget?: { workerId?: string | null; platform?: string | null; model?: string | null; timeoutSeconds?: number | null; executionProfile?: { key: string; sourceRevision?: string; network?: string; resources?: { cpu: number; memoryMiB: number } } | null } | null;
  };
  preset?: string | null;
  configSnapshot?: { grayscaleTaskId?: string; agentLabel?: string; [key: string]: unknown };
  watchMode?: boolean;
  watchEnabledAt?: string | null;
  evaluatorIds: string[];
  evaluatorConfigs: EvaluatorRunConfigMap;
  createdAt: string;
  cases: Array<{
    id: string;
    executionId: string | null;
    taskId: string | null;
    input: string;
    actualOutput: string;
    referenceOutput: string | null;
    traceStatus: 'pending' | 'ready' | 'failed' | null;
    traceError: string | null;
    traceAttemptNo: number | null;
    traceAttemptStatus: string | null;
    caseValues?: Record<string, unknown> | null;
    executionProgress?: CaseProgress | null;
    benchmark?: {
      runId?: string; runAttemptNo?: number; generation?: number; revision?: number; evaluationAttemptNo?: number; traceId?: string | null; traceTaskId?: string | null; executionId?: string | null;
      harborTraceStatus?: BenchmarkProgressInput['harborTraceStatus'];
      submissionSource?: string;
      reliability?: {
        condition: string;
        class: string | null;
        repeat: number;
        evidence: { strict: boolean; applied: number; failedChecks: { check: string; detail: string }[];
          decided: number; modelFeedbackConfirmed: number; confidence: number | null; tools: string[] | null;
          agentSeconds: number | null } | null;
      } | null;
      adapterKey: string;
      displayName: string;
      externalCaseId: string;
      publicPayload: unknown;
      presentation: BenchmarkPresentation | null;
      reference: { description: string };
      primaryMetric: { key: string; value: boolean | number | null } | null;
      nativeMetrics?: Record<string, unknown>;
      submissions: Array<{
        artifactId: string;
        name: string;
        kind: string;
        mediaType: string;
        sha256: string;
        sizeBytes: number;
        contentUrl: string;
      }>;
      evidenceArtifacts: Array<{
        artifactId: string;
        name: string;
        kind: string;
        mediaType: string;
        sha256: string;
        sizeBytes: number;
        contentUrl: string;
      }>;
      runStatus: string;
      progressDetails?: BenchmarkProgressDetails;
      environmentFacts?: { imageId: string | null; toolBoundary: string | null; controllerBoundary: string | null; network: string | null } | null;
      cleanupStatus?: string | null;
      progressStage: string | null;
      workspaceProvider: string | null;
      evaluationStatus: string | null;
      evaluationWaitCode?: string | null;
      failure?: { code: string; message: string | null } | null;
    };
  }>;
  results: Array<{
    id: string;
    caseId: string;
    evaluatorId: string;
    status: string;
    score: number | null;
    points: unknown;
    evidence: unknown;
    humanScore: number | null;
    errorMessage: string | null;
    attempts: number;
    durationMs: number | null;
  }>;
  progress: { total: number; done: number; failed: number; pending: number };
  traceProgress: { total: number; ready: number; failed: number; pending: number } | null;
  executionProgress: { total: number; succeeded: number; failed: number; pending: number } | null;
  evaluationProgress: { total: number; succeeded: number; failed: number; pending: number; skipped?: number; unscored?: number } | null;
  overall: number | null;
  breakdown: EvaluatorBreakdownRow[];
  baselineTrend: BaselineTrend | null;
  caseTotal: number;
  /** 按可靠性条件或大类筛选时的用例数（分页用）。 */
  filteredCaseTotal?: number;
  /** Harbor 可靠性评测的指标；非可靠性实验为 null。 */
  reliability?: ReliabilitySummary | null;
  casePage: number;
  casePageSize: number;
  locatedCaseId?: string | null;
}

const STATUS_META: Record<string, { label: string; bg: string; fg: string }> = {
  draft: { label: '运行中', bg: 'var(--tag-amber-bg)', fg: 'var(--tag-amber-fg)' },
  running: { label: '运行中', bg: 'var(--tag-amber-bg)', fg: 'var(--tag-amber-fg)' },
  done: { label: '已完成', bg: 'var(--tag-green-bg)', fg: 'var(--tag-green-fg)' },
  partial: { label: '部分完成', bg: 'var(--tag-amber-bg)', fg: 'var(--tag-amber-fg)' },
  failed: { label: '失败', bg: 'var(--tag-red-bg)', fg: 'var(--tag-red-fg)' },
};

const TH: React.CSSProperties = {
  textAlign: 'left', padding: '8px 12px', fontSize: 11, fontWeight: 600,
  color: 'var(--foreground-muted)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
};
const STICKY_TH: React.CSSProperties = {
  ...TH, position: 'sticky', top: 0, zIndex: 1, background: 'var(--card-bg)',
};
const TD: React.CSSProperties = {
  padding: '9px 12px', fontSize: 12, color: 'var(--foreground)',
  borderBottom: '1px solid var(--border)', verticalAlign: 'top',
};
// 操作列按钮：详情/重试同尺寸同形状，只用颜色区分主次
const ACTION_BTN: React.CSSProperties = {
  fontSize: 11.5, padding: '3px 10px', borderRadius: 6, lineHeight: 1.5,
  border: '1px solid var(--border)', background: 'var(--card-bg)',
  cursor: 'pointer', textDecoration: 'none', whiteSpace: 'nowrap',
  display: 'inline-flex', alignItems: 'center',
};
const CARD: React.CSSProperties = {
  background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 10,
};

function truncate(text: string | null | undefined, max: number): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '—';
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function fmtScore(v: number | null): string {
  return typeof v === 'number' ? String(v) : '—';
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function responseError(value: unknown, fallback: string): string {
  if (!value || typeof value !== 'object') return fallback;
  const error = (value as { error?: unknown }).error;
  if (typeof error === 'string' && error) return error;
  return error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
    ? String((error as { message: string }).message)
    : fallback;
}

const DEFAULT_BENCHMARK_CASE_COLUMNS: readonly BenchmarkPresentationColumn[] = [
  { path: 'input', label: '输入', type: 'text' },
  { path: 'externalCaseId', label: 'Case', type: 'code' },
];

export function ExperimentDetail({
  id,
  embedded = false,
  onBack,
  onOpenCase,
}: {
  id: string;
  embedded?: boolean;
  onBack?: () => void;
  onOpenCase?: (caseId: string) => void;
}) {
  const { user } = useAuth();
  const router = useRouter();
  const [detail, setDetail] = useState<ExperimentDetail | null>(null);
  const lookup = useEvaluatorLookup(user,detail?.configSnapshot);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [retryingCaseId, setRetryingCaseId] = useState('');
  const { casePage, casePageSize, focusCaseId, updatePagination, acceptPagination } = useExperimentCasePagination(embedded);
  const [reliabilityFilter, setReliabilityFilter] = useState<ReliabilityFilter>({});
  /** 按条件或大类筛选运行列表，并回到第 1 页。 */
  const filterReliabilityRuns = (next: ReliabilityFilter) => { setReliabilityFilter(next); updatePagination(1, casePageSize); };
  const [highlightedCaseId, setHighlightedCaseId] = useState('');
  const [addCasesOpen, setAddCasesOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [comments, setComments] = useState<EvalCommentRow[]>([]);
  const loadSequence = useRef(0);
  const loadFlight = useRef<Promise<void> | null>(null);

  const loadComments = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch(
        `/api/experiments/${encodeURIComponent(id)}/comments?user=${encodeURIComponent(user)}&scope=all`,
      );
      const data = await res.json();
      setComments(Array.isArray(data?.items) ? data.items : []);
    } catch {
      setComments([]);
    }
  }, [user, id]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadComments(), 0);
    return () => window.clearTimeout(timer);
  }, [loadComments]);

  const fetchDetail = useCallback(async (silent = false) => {
    if (!user) return;
    const sequence = ++loadSequence.current;
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch(
        `/api/experiments/${encodeURIComponent(id)}?user=${encodeURIComponent(user)}&casePage=${casePage}&casePageSize=${casePageSize}${focusCaseId ? `&locateCaseId=${encodeURIComponent(focusCaseId)}` : ''}${reliabilityFilter.condition ? `&condition=${encodeURIComponent(reliabilityFilter.condition)}` : ''}${reliabilityFilter.class ? `&class=${encodeURIComponent(reliabilityFilter.class)}` : ''}`,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(String(data?.error || '加载实验失败'));
      if (sequence !== loadSequence.current) return;
      setDetail(previous => {
        if (!previous || previous.id !== data.id || !Array.isArray(data.cases)) return data;
        const retained = new Set<string>();
        const cases = (data.cases as ExperimentDetail['cases']).map(next => {
          const old = previous.cases.find(item => item.id === next.id);
          const ordinary = old?.executionProgress && next.executionProgress ? (data.scope === 'skill-workbench' ? acceptSkillRunProgress(old.executionProgress as SkillRunProgress, next.executionProgress as SkillRunProgress) : acceptCaseProgress(old.executionProgress, next.executionProgress)) : next.executionProgress;
          const benchmark = old?.benchmark && next.benchmark ? acceptBenchmarkProgress(old.benchmark, next.benchmark) : next.benchmark;
          if (old && (old.executionProgress && ordinary === old.executionProgress || old.benchmark && benchmark === old.benchmark)) {
            retained.add(next.id);
            return old;
          }
          if (ordinary && ordinary !== next.executionProgress) return { ...next, executionProgress: ordinary, executionId: ordinary.executionId, taskId: ordinary.traceId };
          if (benchmark && benchmark !== next.benchmark) return { ...next, benchmark, executionId: benchmark.executionId || null, taskId: benchmark.traceTaskId || benchmark.traceId || null };
          return next;
        });
        return { ...data, cases, results: [...data.results.filter((result: { caseId: string }) => !retained.has(result.caseId)), ...previous.results.filter(result => retained.has(result.caseId))] };
      });
      setRefreshFailed(false);
      acceptPagination(data);
      setError('');
    } catch (e: unknown) {
      if (silent && sequence === loadSequence.current) setRefreshFailed(true);
      if (!silent && sequence === loadSequence.current) {
        setError(errorMessage(e, '加载实验失败'));
        setDetail(null);
      }
    } finally {
      if (!silent && sequence === loadSequence.current) setLoading(false);
    }
  }, [user, id, casePage, casePageSize, focusCaseId, acceptPagination, reliabilityFilter]);

  const load = useCallback(async (silent = false, force = false) => {
    const sequenceBeforeWait = loadSequence.current;
    if (loadFlight.current) {
      await loadFlight.current;
      if (silent && !force) return;
    }
    while (loadFlight.current) await loadFlight.current;
    if (sequenceBeforeWait !== loadSequence.current) return;
    const request = fetchDetail(silent);
    loadFlight.current = request;
    try { await request; } finally { if (loadFlight.current === request) loadFlight.current = null; }
  }, [fetchDetail]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void load(true, true); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [load]);

  useEffect(() => () => { loadSequence.current += 1; }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => { window.clearTimeout(timer); loadSequence.current += 1; };
  }, [load]);

  // 运行中、仍有未收敛子任务或监听开启时持续轮询；串行发请求，避免旧响应覆盖新快照。
  useEffect(() => {
    if (!detail || (
      detail.status !== 'running'
      && detail.progress.pending === 0
      && !detail.traceProgress?.pending
      && !detail.watchMode
      && !refreshFailed
      && !detail.cases.some(item => item.executionProgress && ['running', 'waiting', 'retry_wait'].includes(item.executionProgress.status))
      && !detail.cases.some((item) => item.benchmark && (
        benchmarkExecutionProgress(item.benchmark, Date.now()).active || isHarborTracePending(item.benchmark)
      ))
    )) return;
    let cancelled = false;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(async () => {
        await load(true);
        if (!cancelled) schedule();
      }, detail.scope ? 5000 : 2000);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [detail, load, refreshFailed]);

  // 同一入口由服务端判断：Trace 未生成则重跑并绑定；否则重试失败的评估行。
  const retryCase = useCallback(async (caseId: string) => {
    if (!user || retryingCaseId || !detail) return;
    setRetryingCaseId(caseId);
    loadSequence.current += 1;
    try {
      const progress = detail.cases.find(item => item.id === caseId)?.executionProgress as SkillRunProgress | undefined;
      const taskId = detail.configSnapshot?.grayscaleTaskId;
      const skillRetry = detail.scope === 'skill-workbench' && detail.preset === 'trigger' && taskId && progress;
      const res = await apiFetch(
        skillRetry ? `/api/debug/grayscale-tasks/${encodeURIComponent(String(taskId))}`
          : `/api/experiments/${encodeURIComponent(id)}/cases/${encodeURIComponent(caseId)}/retry?user=${encodeURIComponent(user)}`,
        skillRetry ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user, action: 'retry-run', caseId: progress.datasetCaseId, side: 'b', runIndex: progress.runIndex }) } : { method: 'POST' },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(responseError(data, '重试失败'));
      loadSequence.current += 1;
      await load(true, true);
    } catch (e: unknown) {
      setError(errorMessage(e, '重试失败'));
    } finally {
      setRetryingCaseId('');
    }
  }, [user, id, retryingCaseId, detail, load]);

  const [stoppingWatch, setStoppingWatch] = useState(false);
  const stopWatch = useCallback(async () => {
    if (!user || stoppingWatch) return;
    if (!window.confirm('停止监听后，将不再自动加入新的 Trace；已开始的评测继续完成，已有结果保留。确认停止？')) return;
    setStoppingWatch(true);
    try {
      const res = await apiFetch(
        `/api/experiments/${encodeURIComponent(id)}`,
        { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user, watchMode: false }) },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(String(data?.error || '停止监听失败'));
      await load(true);
    } catch (e: unknown) {
      setError(errorMessage(e, '停止监听失败'));
    } finally {
      setStoppingWatch(false);
    }
  }, [user, id, stoppingWatch, load]);

  const status = STATUS_META[detail?.status ?? 'draft'] ?? STATUS_META.draft;

  // 聚合口径（整体均分/评估器分解）由服务端按全量结果算好返回
  const overall = detail?.overall ?? null;
  const breakdown = detail?.breakdown ?? [];
  // caseRows = 当前页 case（服务端已分页）+ 逐 case 得分（用本页结果算）
  // 对比模式（type='llm'）不走 caseRows——ComparisonDetail 自带 pairing 数据；guard 避免 undefined.map()
  const caseRows = useMemo(() => {
    if (!detail || detail.type === 'llm' || !detail.cases || !detail.results) return [];
    return detail.cases.map((c) => ({
      ...c,
      scores: caseScore(
        detail.results.filter((r) => r.caseId === c.id),
        id => detail.scope === 'benchmark' && id.startsWith('benchmark:') ? 'res' : lookup.categoryOf(id),
        detail.evaluatorIds,
      ),
    }));
  }, [detail, lookup]);

  // 本实验是否含依赖预期输出的评估器——新增 case 时据此提示"不标注会不记分"
  const needsReference = useMemo(
    () => (detail?.evaluatorIds ?? []).some((eid) => lookup.requiresReference(eid)),
    [detail, lookup],
  );
  const needsDatasetInput = useMemo(
    () => (detail?.evaluatorIds ?? []).some((eid) => lookup.requiresDatasetInput(eid)),
    [detail, lookup],
  );

  const caseTotal = detail?.filteredCaseTotal ?? detail?.caseTotal ?? 0;
  const reliabilityColumns = Boolean(detail?.reliability);
  const hasItemProgress = Boolean(detail?.executionProgress && detail?.evaluationProgress);
  const totalPages = Math.max(1, Math.ceil(caseTotal / casePageSize));
  const pagedRows = caseRows;
  const benchmark = detail?.cases.find((item) => item.benchmark)?.benchmark;
  const benchmarkPresentation = detail?.cases.find((item) => item.benchmark?.presentation)?.benchmark?.presentation;
  const isHarbor = detail?.scope === 'benchmark' && (detail.benchmarkAdapterKey === 'harbor' || detail.cases.some(item => item.benchmark?.adapterKey === 'harbor'));
  const benchmarkCaseColumns = benchmarkPresentation?.caseTable.columns || DEFAULT_BENCHMARK_CASE_COLUMNS;
  const benchmarkMetricPresentation = benchmarkPresentation?.result?.primaryMetric;
  const executionTimeoutSeconds = Number(detail?.reusableConfig?.executionTarget?.timeoutSeconds);
  const agentLabel = typeof detail?.configSnapshot?.agentLabel === 'string' ? detail.configSnapshot.agentLabel.trim() : '';
  const displayAgentName = agentLabel || detail?.agentName || '—';
  const focusVisible = Boolean(!loading && focusCaseId && detail?.id === id && detail.casePage === casePage
    && detail.casePageSize === casePageSize && detail.cases.some(item => item.id === focusCaseId));
  useEffect(() => {
    if (!focusCaseId || !focusVisible) return;
    const row = document.getElementById(caseRowId(focusCaseId));
    if (!row) return;
    const scroll = window.setTimeout(() => {
      row.scrollIntoView({ block: 'center', behavior: 'auto' });
      setHighlightedCaseId(focusCaseId);
    }, 0);
    const clear = window.setTimeout(() => setHighlightedCaseId(''), 2500);
    return () => { window.clearTimeout(scroll); window.clearTimeout(clear); };
  }, [id, focusCaseId, focusVisible]);

  return (
    <>
      {!embedded && <AppTopBar
        title={detail ? displayedExperimentName(detail.name, detail.createdAt) : '实验详情'}
        actions={user && detail ? <ExperimentRenameButton
          experimentId={detail.id}
          user={user}
          name={detail.name}
          createdAt={detail.createdAt}
          onRenamed={(name) => {
            setDetail((current) => current ? { ...current, name } : current);
            void load(true);
          }}
          showLabel
        /> : undefined}
      />}
      <PageContainer
        variant={embedded ? 'canvas' : 'default'}
        className={embedded ? 'overflow-visible [&>*]:shrink-0' : '!pt-2 [&>*]:shrink-0'}
      >
        {!embedded && (
          <Button asChild variant="ghost" size="sm" className="mb-3 self-start px-2 text-foreground-secondary">
            <Link href="/experiments">
              <ArrowLeft className="size-3.5" aria-hidden />
              返回实验列表
            </Link>
          </Button>
        )}
        {embedded && onBack && (
          <button type="button" onClick={onBack} style={{ ...ACTION_BTN, marginBottom: 12 }}>‹ 返回实验记录</button>
        )}
        {user && <PendingExperimentCancellations user={user} />}
        {loading ? (
          <div style={{ padding: 32, textAlign: 'center', fontSize: 12, color: 'var(--foreground-muted)' }}>加载中…</div>
        ) : error && !detail ? (
          <div style={{ padding: 32, textAlign: 'center', fontSize: 12, color: 'var(--error)' }}>{error}</div>
        ) : !detail ? (
          <div style={{ padding: 32, textAlign: 'center', fontSize: 12, color: 'var(--error)' }}>实验不存在</div>
        ) : detail.type === 'llm' ? (
          <>
            {error && (
              <div style={{ ...CARD, padding: 10, marginBottom: 12, fontSize: 12, color: 'var(--error)' }}>{error}</div>
            )}
            <ExperimentAssetVersions snapshot={detail.configSnapshot}/>
            <ComparisonDetail detail={detail as unknown as import('@/lib/engine/experiment/comparison-runner').ComparisonDetailData} />
          </>
        ) : (
          <>
            {error && (
              <div style={{ ...CARD, padding: 10, marginBottom: 12, fontSize: 12, color: 'var(--error)' }}>{error}</div>
            )}

            {/* 监听中横幅 */}
            {detail.watchMode && (
              <div style={{
                ...CARD, padding: '12px 16px', marginBottom: 14,
                display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 12,
                background: 'var(--tag-green-bg)', borderColor: 'var(--tag-green-fg)',
              }}>
                <span style={{
                  width: 8, height: 8, borderRadius: '50%', background: 'var(--tag-green-fg)',
                  display: 'inline-block', flex: '0 0 auto',
                }} />
                <span style={{ fontWeight: 600, color: 'var(--tag-green-fg)' }}>监听中</span>
                <span style={{ color: 'var(--foreground-secondary)' }}>
                  自动评测 Agent <b style={{ color: 'var(--foreground)' }}>{displayAgentName}</b> 在监听开启后开始、且状态为已完成的 Trace；未上报开始时间时，以首次入库时间为准
                  {detail.watchEnabledAt && `（自 ${new Date(detail.watchEnabledAt).toLocaleString('zh-CN', { hour12: false })} 起）`}
                </span>
                <button
                  onClick={stopWatch}
                  disabled={stoppingWatch}
                  style={{
                    marginLeft: 'auto', fontSize: 12, padding: '5px 14px', borderRadius: 7,
                    border: '1px solid var(--tag-green-fg)', background: 'var(--card-bg)',
                    color: 'var(--tag-green-fg)', cursor: stoppingWatch ? 'default' : 'pointer',
                    opacity: stoppingWatch ? 0.6 : 1, fontWeight: 600, whiteSpace: 'nowrap',
                  }}
                >
                  {stoppingWatch ? '停止中…' : '停止监听'}
                </button>
              </div>
            )}

            {/* 顶部状态条 */}
            <div style={{
              ...CARD, padding: 16, marginBottom: 14,
              fontSize: 12,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
              <span style={{
                fontSize: 11, padding: '2px 8px', borderRadius: 10, fontWeight: 500,
                background: status.bg, color: status.fg,
              }}>
                {status.label}
              </span>
              <span><span style={{ color: 'var(--foreground-muted)' }}>{detail.reusableConfig?.traceSource === 'import' ? '提交来源：' : '待评测 Agent：'}</span>{displayAgentName}</span>
              {detail.reusableConfig?.traceSource === 'generate' && detail.reusableConfig.executionTarget && (
                <span><span style={{ color: 'var(--foreground-muted)' }}>运行模型：</span>{detail.reusableConfig.executionTarget.model || '平台默认'}</span>
              )}
              {detail.reusableConfig?.executionTarget?.platform&&<span><span style={{color:'var(--foreground-muted)'}}>执行平台：</span>{detail.reusableConfig.executionTarget.platform} · {detail.reusableConfig.executionTarget.workerId||'原Trace'}</span>}
              {detail.executionConcurrency != null && <span><span style={{ color: 'var(--foreground-muted)' }}>执行并发：</span>{detail.executionConcurrency}</span>}
              {detail.reusableConfig?.executionTarget?.executionProfile && <span><span style={{ color: 'var(--foreground-muted)' }}>执行环境：</span>{detail.reusableConfig.executionTarget.executionProfile.key}{detail.reusableConfig.executionTarget.executionProfile.sourceRevision && ` · ${detail.reusableConfig.executionTarget.executionProfile.sourceRevision.slice(0, 12)}`} · {detail.reusableConfig.executionTarget.executionProfile.network === 'deny' ? '工具断网' : detail.reusableConfig.executionTarget.executionProfile.network === 'allow' ? '允许联网' : '客户端默认网络'}{detail.reusableConfig.executionTarget.executionProfile.resources && <> · {detail.reusableConfig.executionTarget.executionProfile.resources.cpu} CPU / {detail.reusableConfig.executionTarget.executionProfile.resources.memoryMiB} MiB</>}</span>}
              {Number.isSafeInteger(executionTimeoutSeconds) && executionTimeoutSeconds > 0 && (
                <span><span style={{ color: 'var(--foreground-muted)' }}>{detail.scope === 'benchmark' ? '单次运行上限' : 'Agent 单次执行上限'}：</span>{executionTimeoutSeconds} 秒</span>
              )}
              {hasItemProgress ? (
                <>
                  <span><span style={{ color: 'var(--foreground-muted)' }}>执行成功：</span>{detail.executionProgress!.succeeded} 项</span>
                  <span><span style={{ color: 'var(--foreground-muted)' }}>执行失败：</span>{detail.executionProgress!.failed} 项</span>
                  <span><span style={{ color: 'var(--foreground-muted)' }}>评测成功：</span>{detail.evaluationProgress!.succeeded} 项</span>
                  <span><span style={{ color: 'var(--foreground-muted)' }}>评测失败：</span>{detail.evaluationProgress!.failed} 项</span>
                  <span>未评测：{detail.evaluationProgress!.skipped || 0} 项</span>
                  <span>未计分：{detail.evaluationProgress!.unscored || 0} 项</span>
                </>
              ) : (
                <span><span style={{ color: 'var(--foreground-muted)' }}>Case：</span>{detail.caseTotal}</span>
              )}
              <span><span style={{ color: 'var(--foreground-muted)' }}>评估器：</span>{detail.evaluatorIds.length}</span>
              <span style={{ color: 'var(--foreground-muted)' }}>
                创建于 {new Date(detail.createdAt).toLocaleString('zh-CN', { hour12: false })}
              </span>
              {!hasItemProgress && detail.progress?.total > 0 && (
                <span>
                  <span style={{ color: 'var(--foreground-muted)' }}>进度：</span>
                  {detail.progress.done} 完成 / {detail.progress.failed} 失败 / {detail.progress.pending} 待执行
                </span>
              )}
              {!hasItemProgress && detail.traceProgress && (
                <span>
                  <span style={{ color: 'var(--foreground-muted)' }}>Trace：</span>
                  {detail.traceProgress.ready} 已生成 / {detail.traceProgress.failed} 失败 / {detail.traceProgress.pending} 生成中
                </span>
              )}
              </div>
              <RuntimeParameterSnapshot definition={detail.executionParameterDefinition} options={detail.executionAgentOptions} />
              <ExperimentAssetVersions snapshot={detail.configSnapshot} />
            </div>

            {detail.traceProgress && detail.traceProgress.failed > 0 && (
              <div style={{
                ...CARD, padding: '10px 14px', marginBottom: 14, fontSize: 12,
                background: 'var(--tag-red-bg)', color: 'var(--tag-red-fg)',
              }}>
                {detail.traceProgress.failed} 个 Case 未生成有效 Trace，已跳过评估且不计入综合得分。
                {detail.traceProgress.ready > 0 && ` 其余 ${detail.traceProgress.ready} 个 Case 正常评估。`}
              </div>
            )}

            {/* 整体表现卡（整行） */}
            <div style={{ ...CARD, padding: '18px 20px', marginBottom: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--foreground-secondary)', marginBottom: 8 }}>
                整体表现 · {detail.caseTotal} 个 case
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                <span style={{ fontSize: 34, fontWeight: 700, lineHeight: 1, color: 'var(--accent)' }}>
                  {fmtScore(overall)}
                </span>
                <span style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>综合均分（仅计入评估成功且有分的结果）</span>
              </div>
            </div>

            {/* 评估器分解 */}
            {breakdown.length > 0 && (
              <div style={{ ...CARD, marginBottom: 14 }}>
                <div style={{
                  padding: '11px 16px', borderBottom: '1px solid var(--border)',
                  fontSize: 12.5, fontWeight: 600,
                }}>
                  评估器分解
                </div>
                <div style={{ padding: '12px 16px', display: 'grid', gap: 12 }}>
                  {breakdown.map((row) => {
                    const configSummary = summarizeEvaluatorRunConfig(
                      row.evaluatorId,
                      detail.evaluatorConfigs?.[row.evaluatorId as keyof EvaluatorRunConfigMap],
                    );
                    const isBenchmarkEvaluator = detail.scope === 'benchmark'
                      && row.evaluatorId.startsWith('benchmark:');
                    const evaluatorName = isBenchmarkEvaluator
                      ? (!isHarbor && benchmarkPresentation?.evaluator?.displayName)
                        || benchmarkEvaluatorDisplayName(benchmark?.displayName)
                      : lookup.nameOf(row.evaluatorId);
                    return (
                    <div key={row.evaluatorId} style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                      <div style={{ width: 240, minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {detail.preset === 'trigger'
                              ? ({
                                'skill-trigger-analyzer': 'skill-trigger-analyzer',
                                'skill-trigger-accuracy': 'skill-trigger-analyzer（历史结果）',
                                'preset-agent-task-completion': 'skill-trigger-analyzer（历史结果）',
                                'preset-result-accuracy': 'skill-trigger-analyzer（历史结果）',
                              }[row.evaluatorId] || evaluatorName)
                            : evaluatorName}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--foreground-muted)', marginTop: 2 }}>
                          {isBenchmarkEvaluator
                            ? '预置 · Benchmark 评测'
                            : lookup.tagsOf(row.evaluatorId).join(' · ') || row.evaluatorId}
                        </div>
                        {configSummary && (
                          <div title={configSummary} style={{
                            fontSize: 10.5, color: 'var(--primary)', marginTop: 2,
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          }}>
                            配置：{configSummary}
                          </div>
                        )}
                      </div>
                      <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ flex: 1, height: 8, borderRadius: 5, background: 'var(--background-secondary)', overflow: 'hidden' }}>
                          <div style={{
                            width: `${row.avg ?? 0}%`, height: '100%', borderRadius: 5,
                            background: 'var(--accent)',
                          }} />
                        </div>
                        <span style={{ width: 44, textAlign: 'right', fontSize: 13, fontWeight: 700, color: 'var(--accent)' }}>
                          {fmtScore(row.avg)}
                        </span>
                      </div>
                      <span style={{ width: 120, flexShrink: 0, fontSize: 10.5, color: 'var(--foreground-muted)', textAlign: 'right' }}>
                        已计分 {row.scored} / {detail.caseTotal} 项
                        {row.scored < detail.caseTotal && <span style={{ display: 'block' }}>均分仅含已计分项</span>}
                        {row.failed > 0 && (
                          <span style={{ display: 'block', color: 'var(--error)' }}>{row.failed} 项评估失败</span>
                        )}
                        {row.adjusted > 0 && (
                          <span style={{ display: 'block', color: 'var(--warning)' }}>{row.adjusted} 项人工修正</span>
                        )}
                      </span>
                    </div>
                    );
                  })}
                </div>
              </div>
            )}

            {detail.baselineTrend && (
              <ExperimentBaselineTrend key={detail.id} trend={detail.baselineTrend} />
            )}

            {detail.reliability && (
              <ReliabilityPanel summary={detail.reliability} filter={reliabilityFilter} onFilter={filterReliabilityRuns} />
            )}

            {/* Case 明细表 */}
            <div style={{ ...CARD, overflow: 'hidden' }}>
              <div style={{
                padding: '11px 16px', borderBottom: '1px solid var(--border)',
                display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
              }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>Case 明细</span>
                {detail.reliability && (
                  <ReliabilityFilterBar summary={detail.reliability} filter={reliabilityFilter} onFilter={filterReliabilityRuns} />
                )}
                {notice && (
                  <span style={{ fontSize: 11.5, color: 'var(--success, var(--accent))' }}>{notice}</span>
                )}
                <span style={{ flex: 1 }} />
                {detail.scope !== 'benchmark' && (
                  <button
                    onClick={() => { setNotice(''); setAddCasesOpen(true); }}
                    style={{
                      ...ACTION_BTN, color: 'var(--accent)', borderColor: 'var(--accent)', fontWeight: 600,
                    }}
                  >
                    + 新增 Case
                  </button>
                )}
              </div>
              {focusCaseId && detail.locatedCaseId === null && (
                <p role="status" className="border-t border-border px-4 py-2 text-sm text-foreground-secondary">该 Case 已删除或不在当前实验中，已返回有效分页。</p>
              )}
              <div className="overflow-x-auto">
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: isHarbor ? 960 : detail.scope === 'benchmark' ? 1280 : 1100 }}>
                  <thead>
                    <tr>
                      {isHarbor ? <>
                        <th style={{ ...STICKY_TH, width: 240 }}>任务标识</th>
                        {reliabilityColumns && <>
                          <th style={{ ...STICKY_TH, width: 150 }}>条件</th>
                          <th style={{ ...STICKY_TH, width: 56 }}>第几次</th>
                          <th style={{ ...STICKY_TH, width: 150 }}>证据</th>
                        </>}
                        <th style={STICKY_TH}>任务指令</th>
                        <th style={{ ...STICKY_TH, width: 220 }}>执行进度</th>
                      </> : <>
                      {detail.scope === 'benchmark'
                        ? benchmarkCaseColumns.map((column) => (
                            <th
                              key={column.path}
                              title={column.description}
                              style={{ ...STICKY_TH, width: column.width, minWidth: column.width }}
                            >
                              {column.label}
                            </th>
                          ))
                        : <th style={STICKY_TH}>输入</th>}
                      <th style={STICKY_TH}>{detail.scope === 'benchmark' ? '执行进度' : '预期输出'}</th>
                      {(!detail.scope || detail.scope === 'skill-workbench') && <th style={STICKY_TH}>执行进度</th>}
                      <th style={STICKY_TH}>{detail.scope === 'benchmark' ? '提交物' : '实际输出'}</th>
                      {detail.scope === 'benchmark' && (
                        <th style={STICKY_TH}>{benchmarkMetricPresentation?.label || '主指标'}</th>
                      )}
                      </>}
                      <th style={{ ...STICKY_TH, width: 72 }}>综合得分</th>
                      <th style={{ ...STICKY_TH, width: 72 }}>结果得分</th>
                      <th style={{ ...STICKY_TH, width: 72 }}>轨迹得分</th>
                      <th style={{ ...STICKY_TH, width: 128, textAlign: 'center', right: 0, zIndex: 2, boxShadow: '-6px 0 8px -6px rgba(0,0,0,.18)' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedRows.map((c) => (
                      <tr key={c.id} id={caseRowId(c.id)} style={{ scrollMarginBlock: 80,
                        background: focusVisible && highlightedCaseId === c.id ? 'var(--background-secondary)' : undefined }}>
                        {isHarbor ? <>
                          <td style={{ ...TD, overflowWrap: 'anywhere', fontFamily: 'var(--font-mono, monospace)' }}>
                            {c.benchmark?.externalCaseId || '—'}
                          </td>
                          {reliabilityColumns && <>
                            <td style={TD} title={c.benchmark?.reliability ? `${c.benchmark.reliability.condition}${c.benchmark.reliability.class ? ` · ${c.benchmark.reliability.class}` : ''}` : undefined}>
                              {c.benchmark?.reliability ? <>
                                {reliabilityConditionLabel(c.benchmark.reliability.condition, c.benchmark.reliability.repeat)}
                                {c.benchmark.reliability.class && (
                                  <span style={{ display: 'block', fontSize: 11, color: 'var(--foreground-muted)' }}>
                                    {CLASS_COPY[c.benchmark.reliability.class]?.label ?? c.benchmark.reliability.class}
                                  </span>
                                )}
                              </> : '—'}
                            </td>
                            <td style={TD}>{c.benchmark?.reliability?.repeat ?? '—'}</td>
                            <td style={TD}>
                              {c.benchmark?.reliability
                                ? <ReliabilityEvidenceBadge condition={c.benchmark.reliability.condition} evidence={c.benchmark.reliability.evidence} />
                                : '—'}
                            </td>
                          </>}
                          <td style={{ ...TD, maxWidth: 320 }} title={c.input}>{truncate(c.input, 100)}</td>
                          <td style={TD}>
                            {c.benchmark
                              ? <BenchmarkExecutionProgress benchmark={c.benchmark} caseTitle={c.benchmark.externalCaseId || c.input} refreshFailed={refreshFailed} />
                              : <span className="text-foreground-muted">进度暂不可用</span>}
                          </td>
                        </> : <>
                        {detail.scope === 'benchmark'
                          ? benchmarkCaseColumns.map((column) => {
                              const value = benchmarkPresentationText(benchmarkPresentationValue({
                                input: c.input,
                                externalCaseId: c.benchmark?.externalCaseId,
                                values: c.caseValues,
                                publicPayload: c.benchmark?.publicPayload,
                              }, column.path), { format: column.format });
                              return (
                                <td
                                  key={column.path}
                                  title={value}
                                  style={{
                                    ...TD,
                                    width: column.width,
                                    minWidth: column.width,
                                    maxWidth: column.width || 280,
                                    ...(column.type === 'code' ? { fontFamily: 'var(--font-mono, monospace)' } : {}),
                                    ...(column.type === 'number' ? { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } : {}),
                                  }}
                                >
                                  {truncateBenchmarkText(value, column.truncate || 80)}
                                </td>
                              );
                            })
                          : <td style={{ ...TD, maxWidth: 280 }}>{truncate(c.input, 80)}</td>}
                        <td style={{ ...TD, maxWidth: 220 }}>
                          {detail.scope === 'benchmark'
                            ? c.benchmark ? <BenchmarkExecutionProgress benchmark={c.benchmark} caseTitle={c.benchmark.externalCaseId || c.input || 'Case'} refreshFailed={refreshFailed} />
                              : <span className="text-foreground-muted">进度暂不可用</span>
                            : c.referenceOutput ? truncate(c.referenceOutput, 60)
                              : <span style={{ color: 'var(--foreground-muted)', fontSize: 11 }}>未标注</span>}
                        </td>
                        {(!detail.scope || detail.scope === 'skill-workbench') && <td style={{ ...TD, maxWidth: 240 }}>
                          {c.executionProgress ? <CaseExecutionProgress progress={c.executionProgress} title={c.input || 'Case'} refreshingFailed={refreshFailed}
                            evaluationTitle={detail.preset === 'trigger' ? '触发判定' : '执行评测'} retrying={retryingCaseId === c.id} evaluatorName={lookup.nameOf} onRefresh={() => { void load(true, true); }} />
                            : <span className="text-foreground-muted">进度暂不可用</span>}
                        </td>}
                        <td style={{ ...TD, maxWidth: 280, color: 'var(--foreground-secondary)' }}>
                          {detail.scope === 'benchmark' ? (
                            c.benchmark?.submissions.length ? <div>
                              {c.benchmark.environmentFacts && <div style={{ fontSize: 10, color: 'var(--foreground-muted)', overflowWrap: 'anywhere', marginBottom: 6 }}>
                                工具边界：{c.benchmark.environmentFacts.toolBoundary} · 控制器：{c.benchmark.environmentFacts.controllerBoundary} · 网络：{c.benchmark.environmentFacts.network} · 清理：{c.benchmark.cleanupStatus || '待确认'}<br />
                                镜像：{c.benchmark.environmentFacts.imageId || '—'}
                              </div>}
                              <span title={c.benchmark.submissions.map((item) => item.name).join('\n')}>
                                {c.benchmark.submissions.length} 个提交物 · {c.benchmark.submissions.map((item) => item.name).join('、')}
                              </span>
                              <div className="mt-1 truncate text-xs text-foreground-muted" title={c.benchmark.submissions.map((item) => `${item.name} sha256:${item.sha256}`).join('\n')}>
                                {c.benchmark.submissions.map((item) => `${item.name} sha256:${item.sha256}`).join(' · ')}
                              </div>
                            </div> : <span className="text-foreground-muted">尚未生成</span>
                          ) : !detail.scope ? (c.actualOutput ? truncate(c.actualOutput, 80) : <span className="text-foreground-muted">尚未生成</span>) : c.traceStatus === 'failed' ? (
                            <span title={c.traceError || undefined} style={{ color: 'var(--error)', fontSize: 11 }}>
                              {detail.scope === 'skill-workbench' && detail.preset === 'trigger'
                                ? truncate(c.actualOutput || `执行失败：${c.traceError || '未生成有效 Trace'}`, 100)
                                : <>Trace 生成失败{c.traceAttemptNo ? `（已尝试 ${c.traceAttemptNo} 次）` : ''}</>}
                            </span>
                          ) : c.traceStatus === 'pending' ? (
                            <span style={{ color: 'var(--warning)', fontSize: 11 }}>
                              {detail.scope === 'skill-workbench' && detail.preset === 'trigger' && !c.traceAttemptNo
                                ? '等待执行' : `正在生成 Trace${c.traceAttemptNo ? `（第 ${c.traceAttemptNo} 次）` : ''}…`}
                            </span>
                          ) : c.traceStatus === 'ready' && !c.actualOutput ? (
                            <span style={{ color: 'var(--foreground-muted)', fontSize: 11 }}>Trace 已生成（无最终输出）</span>
                          ) : truncate(c.actualOutput, 80)}
                        </td>
                        {detail.scope === 'benchmark' && (
                          <td style={{ ...TD, fontWeight: 700 }}>
                            {benchmarkPresentationText(
                              benchmarkMetricPresentation
                                ? benchmarkPresentationValue(c.benchmark || {}, benchmarkMetricPresentation.path)
                                : c.benchmark?.primaryMetric?.value,
                              {
                                format: benchmarkMetricPresentation?.format,
                                precision: benchmarkMetricPresentation?.precision,
                                unit: benchmarkMetricPresentation?.unit,
                                trueLabel: benchmarkMetricPresentation?.trueLabel,
                                falseLabel: benchmarkMetricPresentation?.falseLabel,
                              },
                            )}
                          </td>
                        )}
                        </>}
                        <td style={{ ...TD, fontWeight: 700 }}>
                          {fmtScore(c.scores.overall)}
                          {c.scores.adjusted > 0 && (
                            <span
                              title={`${c.scores.adjusted} 项评估被人工修正，该分数按人工分算`}
                              style={{ marginLeft: 4, fontSize: 10, fontWeight: 600, color: 'var(--warning)' }}
                            >
                              人工
                            </span>
                          )}
                        </td>
                        <td style={TD}>{fmtScore(c.scores.res)}</td>
                        <td style={TD}>{fmtScore(c.scores.traj)}</td>
                        <td style={{
                          ...TD, width: 128, whiteSpace: 'nowrap', position: 'sticky', right: 0,
                          background: 'var(--card-bg)', boxShadow: '-6px 0 8px -6px rgba(0,0,0,.18)',
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                            {embedded && onOpenCase ? (
                              <button
                                type="button"
                                onClick={() => onOpenCase(c.id)}
                                style={{ ...ACTION_BTN, color: 'var(--accent)', borderColor: 'var(--accent)' }}
                              >
                                详情
                              </button>
                            ) : (
                              <Link
                                href={experimentCaseHref(id, c.id, casePage, casePageSize)}
                                style={{ ...ACTION_BTN, color: 'var(--accent)', borderColor: 'var(--accent)' }}
                              >
                                详情
                              </Link>
                            )}
                            {user && <DeleteExperimentButton user={user} experimentId={id} caseId={c.id}
                              completed={isCompletedExperimentCase(detail.status, c.benchmark?.runStatus, {
                                ...c, evaluatorIds: detail.evaluatorIds, results: detail.results.filter((row) => row.caseId === c.id),
                              })}
                              onDeleted={(experimentDeleted) => experimentDeleted ? router.replace('/experiments') : load(true)} />}
                            {c.benchmark?.submissionSource !== 'imported' && (c.traceStatus === 'failed' || c.scores.failed > 0) && (
                              <button
                                onClick={() => retryCase(c.id)}
                                disabled={!!retryingCaseId}
                                style={{
                                  ...ACTION_BTN, color: 'var(--foreground)',
                                  cursor: retryingCaseId ? 'default' : 'pointer',
                                  opacity: retryingCaseId && retryingCaseId !== c.id ? 0.5 : 1,
                                }}
                              >
                                {retryingCaseId === c.id ? '重试中…' : '重试'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {pagedRows.length === 0 && (
                      <tr>
                        <td
                          colSpan={isHarbor ? (reliabilityColumns ? 10 : 7) : detail.scope === 'benchmark' ? benchmarkCaseColumns.length + 7 : detail.scope && detail.scope !== 'skill-workbench' ? 7 : 8}
                          style={{ ...TD, textAlign: 'center', color: 'var(--foreground-muted)' }}
                        >
                          无有效 Case，暂无评测结果
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '9px 16px',
                borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--foreground-muted)',
              }}>
                共 {caseTotal} 个 case
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 6 }}>
                  每页
                  <select
                    value={casePageSize}
                    onChange={(e) => updatePagination(1, Number(e.target.value))}
                    style={{
                      fontSize: 11, padding: '2px 5px', borderRadius: 6,
                      border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'var(--foreground)',
                    }}
                  >
                    {!CASE_PAGE_SIZE_OPTIONS.includes(casePageSize) && <option value={casePageSize}>{casePageSize}</option>}
                    {CASE_PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                  条
                </label>
                <span style={{ flex: 1 }} />
                <button
                  onClick={() => updatePagination(Math.max(1, casePage - 1), casePageSize)}
                  disabled={casePage <= 1}
                  style={{
                    fontSize: 11, padding: '2px 9px', borderRadius: 6, border: '1px solid var(--border)',
                    background: 'var(--background-secondary)', color: 'var(--foreground)',
                    cursor: casePage <= 1 ? 'default' : 'pointer', opacity: casePage <= 1 ? 0.5 : 1,
                  }}
                >
                  上一页
                </button>
                <span>{casePage} / {totalPages}</span>
                <button
                  onClick={() => updatePagination(Math.min(totalPages, casePage + 1), casePageSize)}
                  disabled={casePage >= totalPages}
                  style={{
                    fontSize: 11, padding: '2px 9px', borderRadius: 6, border: '1px solid var(--border)',
                    background: 'var(--background-secondary)', color: 'var(--foreground)',
                    cursor: casePage >= totalPages ? 'default' : 'pointer', opacity: casePage >= totalPages ? 0.5 : 1,
                  }}
                >
                  下一页
                </button>
              </div>
            </div>

            {/* 实验级评论（针对单个 case / 单个评估器的意见留在各自详情页） */}
            {user && (
              <div style={{ ...CARD, padding: '14px 16px', marginTop: 14 }}>
                <EvalComments
                  experimentId={id}
                  user={user}
                  comments={filterComments(comments, {})}
                  onChanged={loadComments}
                  title="本次评测的评论"
                  placeholder="对这次评测整体结果的意见或建议…"
                />
              </div>
            )}

            {/* 条件挂载：每次打开都是新实例，勾选/标注状态自动重置 */}
            {user && addCasesOpen && (
              <AddExperimentCasesDialog
                onClose={() => setAddCasesOpen(false)}
                onAdded={(msg) => { setNotice(msg); load(true); }}
                experimentId={id}
                agentName={detail.agentName}
                agentLabel={displayAgentName}
                user={user}
                needsReference={needsReference}
                needsDatasetInput={needsDatasetInput}
                configSnapshot={detail.configSnapshot}
              />
            )}
          </>
        )}
      </PageContainer>
    </>
  );
}
