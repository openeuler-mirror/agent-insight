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

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  Diff,
  Loader2,
  Play,
  RefreshCw,
  SkipForward,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';

import { PageHeader } from '@/components/shell/PageHeader';
import { PageContainer } from '@/components/shell/PageContainer';
import { useAuth } from '@/lib/auth/auth-context';
import { apiFetch, getApiUrl } from '@/lib/client/api';
import { useLocale } from '@/lib/client/locale-context';
import { cn } from '@/lib/utils';
import type {
  DemoComparison,
  DemoReadiness,
  DemoSessionView,
  DemoSkillComparison,
  DemoStep,
  DemoFindingSuggestion,
} from '@/lib/demo/coding/types';
import { buildSkillDiff } from '@/lib/demo/coding/skill-diff';

interface DemoPayload {
  session: DemoSessionView | null;
  readiness: DemoReadiness;
}

const STEPS: Array<{ key: DemoStep; zh: string; en: string }> = [
  { key: 'access', zh: '接入', en: 'Connect' },
  { key: 'model', zh: '配置分析模型', en: 'Analysis model' },
  { key: 'baseline', zh: '复现问题', en: 'Reproduce' },
  { key: 'round1', zh: '第 1 轮修复', en: 'Round 1' },
  { key: 'diagnose', zh: '诊断', en: 'Diagnose' },
  { key: 'optimize', zh: '优化 Skill', en: 'Optimize skill' },
  { key: 'round2', zh: '第 2 轮修复', en: 'Round 2' },
  { key: 'compare', zh: '对比验收', en: 'Compare' },
];

const COPY = {
  zh: {
    title: '端到端 Coding 示例',
    kicker: '可真实运行',
    description: '在你自己机器的订单/库存工程上复现问题、运行两轮 Agent 修复、查看 Trace、诊断，并在最后对比业务问题的变化。',
    create: '创建示例会话',
    run: '运行本步',
    rerun: '重新运行本步',
    continue: '继续',
    skip: '跳过',
    check: '检查环境',
    diagnose: '开始诊断',
    openTrace: '查看 Trace',
    openFault: '打开诊断页',
    reset: '重置示例',
    resetDelete: '同时删除本次示例 Trace',
    resetConfirm: '输入 DELETE DEMO TRACES 确认删除',
    deleteConfirmRequired: '删除 Trace 需要输入确认短语。',
    client: '目标客户端',
    noClient: '没有在线且支持示例的客户端，执行下面这条命令同样可以完成本步：',
    copy: '复制',
    copyDone: '已复制',
    status: {
      idle: '未开始',
      running: '进行中',
      awaiting_confirmation: '已完成待确认',
      done: '已完成',
      failed: '失败',
      skipped: '已跳过',
    },
    baselineHint: '示例程序本来就有问题，这一步的失败是预期的。',
    roundHint: '本轮是 Agent 尝试修复；验收未通过说明还没修好，可以重跑。',
    runningStep: '正在执行…',
    runningHint: 'Agent 执行期间看不到中间过程，完成后这里会自动更新验收结果。',
    tracePending: 'Trace 在执行结束后入库，完成后即可直接打开。',
    diagnoseHint: '点击后会立即启动平台智能诊断（AgentDebug），通常需要几分钟（取决于 Trace 规模），页面会自动刷新，不需要再去诊断页手动操作。',
    diagnosing: '正在生成诊断报告…',
    diagnosingHint: 'AgentDebug 正在分析第 1 轮 Trace，页面每几秒自动刷新，完成后会冻结为本次诊断结论。',
    diagnosisFailed: '诊断未能完成',
    diagnoseRetry: '重新诊断',
    diagnosisEmpty: '诊断已完成，但本次 Trace 没有可用于优化 Skill 的发现；示例会继续下一步。',
    harness: '示例运行出错',
    symptoms: '业务症状',
    acceptance: '验收',
    regressions: '新增回归',
    noSymptoms: '没有遗留业务症状',
    passed: '通过',
    failedAcceptance: '未通过',
    invalid: '无效消耗',
    tokens: 'Token',
    cost: '成本',
    latency: '耗时',
    trace: 'Trace',
    notRun: '尚未运行',
    missing: '—',
    suggestions: '来自诊断的优化建议',
    noSuggestions: '本次诊断没有产生可采纳的 Skill 建议。',
    optimizeAutoHint: '进入本步会自动把诊断结论应用到 Skill 并发布新版本，不需要再去工作台手动编辑。',
    optimizeRunning: '正在自动下发优化版本…',
    optimizePublished: '已自动下发优化版本',
    optimizeAlready: '当前已是优化版本',
    optimizeFailed: '优化版本下发失败',
    optimizeRetry: '重新下发',
    skillCompare: 'Skill 前后对比',
    skillInitial: '初始版本',
    skillCurrent: '当前版本',
    skillNotOptimized: '当前仍是初始版本，尚未产生优化版本。',
    skillUnchanged: '无变化',
    viewSkillDiff: '查看完整对比',
    close: '关闭',
    diffAdded: '新增',
    diffRemoved: '删除',
    resetDone: '已重置；下次进入会创建新会话。',
    deleteHint: '默认保留 Trace；勾选删除只清理本次会话关联的数据。',
    loading: '加载中…',
    loadingFailed: '示例环境加载失败',
    loadTimeout: '加载超时，请确认预览服务已启动后重试。',
    retry: '重试',
    signIn: '去登录',
    signInHint: '示例需要登录后才能读写会话数据。',
    redirectingLogin: '尚未登录，正在前往登录页…',
    compareFailed: '对比数据加载失败',
    error: '操作失败',
    install: '客户端安装',
    modelRegistry: '模型注册',
  },
  en: {
    title: 'End-to-end coding demo',
    kicker: 'Runnable by design',
    description: 'Reproduce bugs in a small Node project, run two agent repair rounds, inspect the trace, diagnose, and compare the business symptoms.',
    create: 'Create demo session',
    run: 'Run step',
    rerun: 'Re-run step',
    continue: 'Continue',
    skip: 'Skip',
    check: 'Check environment',
    diagnose: 'Start diagnosis',
    openTrace: 'Open trace',
    openFault: 'Open diagnosis',
    reset: 'Reset demo',
    resetDelete: 'Also delete this demo trace set',
    resetConfirm: 'Type DELETE DEMO TRACES to confirm',
    deleteConfirmRequired: 'Confirmation phrase is required to delete traces.',
    client: 'Target client',
    noClient: 'No online client supports the demo. Run this command on the target machine to complete the step:',
    copy: 'Copy',
    copyDone: 'Copied',
    status: {
      idle: 'Not started',
      running: 'Running',
      awaiting_confirmation: 'Done, awaiting confirmation',
      done: 'Done',
      failed: 'Failed',
      skipped: 'Skipped',
    },
    baselineHint: 'The example is broken on purpose; failure here is expected.',
    roundHint: 'This is the agent attempt. A failed acceptance means it is not fixed yet; re-run is allowed.',
    runningStep: 'Running…',
    runningHint: 'The agent run has no live view; acceptance results appear here when it finishes.',
    tracePending: 'The trace is ingested after the run ends and can be opened right away.',
    diagnoseHint: 'Clicking starts the platform diagnosis (AgentDebug) immediately. It usually takes a few minutes depending on trace size, and this page refreshes automatically — no manual step on the diagnosis page.',
    diagnosing: 'Generating the diagnosis report…',
    diagnosingHint: 'AgentDebug is analysing the round 1 trace. This page refreshes every few seconds and freezes the result when done.',
    diagnosisFailed: 'The diagnosis could not finish',
    diagnoseRetry: 'Diagnose again',
    diagnosisEmpty: 'The diagnosis finished but found nothing to optimize in this trace; the demo continues to the next step.',
    harness: 'Demo harness error',
    symptoms: 'Business symptoms',
    acceptance: 'Acceptance',
    regressions: 'Regressions',
    noSymptoms: 'No remaining business symptoms',
    passed: 'Passed',
    failedAcceptance: 'Failed',
    invalid: 'Invalid spend',
    tokens: 'Tokens',
    cost: 'Cost',
    latency: 'Latency',
    trace: 'Trace',
    notRun: 'Not run yet',
    missing: '—',
    suggestions: 'Suggestions from diagnosis',
    noSuggestions: 'This diagnosis produced no actionable skill suggestions.',
    optimizeAutoHint: 'Entering this step automatically applies the diagnosis and publishes a new skill version — no manual workbench editing.',
    optimizeRunning: 'Publishing the optimized version…',
    optimizePublished: 'Optimized version published',
    optimizeAlready: 'Already optimized',
    optimizeFailed: 'Failed to publish the optimized version',
    optimizeRetry: 'Publish again',
    skillCompare: 'Skill before / after',
    skillInitial: 'Initial version',
    skillCurrent: 'Current version',
    skillNotOptimized: 'Still the initial version; no optimized version yet.',
    skillUnchanged: 'No change',
    viewSkillDiff: 'View full comparison',
    close: 'Close',
    diffAdded: 'added',
    diffRemoved: 'removed',
    resetDone: 'Reset complete. A new session is created next time.',
    deleteHint: 'Traces are kept by default; deleting only removes data related to this session.',
    loading: 'Loading…',
    loadingFailed: 'Failed to load the demo environment',
    loadTimeout: 'Loading timed out. Check that the preview server is running, then retry.',
    retry: 'Retry',
    signIn: 'Sign in',
    signInHint: 'The demo needs a signed-in user to read and write session data.',
    redirectingLogin: 'Not signed in — going to the sign-in page…',
    compareFailed: 'Failed to load the comparison',
    error: 'Action failed',
    install: 'Client installation',
    modelRegistry: 'Model registry',
  },
} as const;

function stepStatus(session: DemoSessionView | null, step: DemoStep) {
  return session?.state.steps[step]?.status || 'idle';
}

function latestRun(session: DemoSessionView | null, step: string) {
  if (!session) return null;
  const runs = session.runs.filter(run => run.step === step && run.status === 'succeeded');
  return runs.length ? runs[runs.length - 1] : null;
}

function StatusIcon({ status }: { status: string }) {
  if (status === 'running') return <Loader2 className="size-4 animate-spin text-primary" />;
  if (status === 'awaiting_confirmation') return <CheckCircle2 className="size-4 text-primary" />;
  if (status === 'done') return <CheckCircle2 className="size-4 text-foreground-muted" />;
  if (status === 'failed') return <XCircle className="size-4 text-error" />;
  if (status === 'skipped') return <SkipForward className="size-4 text-foreground-muted" />;
  return <Circle className="size-4 text-foreground-muted" />;
}

const LOAD_TIMEOUT_MS = 30000;

async function fetchDemoPayload(signal: AbortSignal): Promise<DemoPayload> {
  const response = await apiFetch('/api/demo/coding', { cache: 'no-store', signal });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(payload?.error?.message || `HTTP ${response.status}`), {
      status: response.status,
    });
  }
  if (!payload || typeof payload !== 'object') {
    throw Object.assign(new Error('Invalid response payload'), { status: response.status });
  }
  return payload as DemoPayload;
}

export default function CodingDemoPage() {
  const { locale } = useLocale();
  const { user, authReady } = useAuth();
  const zh = locale !== 'en';
  const copy = COPY[zh ? 'zh' : 'en'] as typeof COPY.zh;
  const [data, setData] = useState<DemoPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadStatus, setLoadStatus] = useState<number | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [compareToken, setCompareToken] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [viewStep, setViewStep] = useState<DemoStep | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [selectedClient, setSelectedClient] = useState('');
  const [comparison, setComparison] = useState<DemoComparison | null>(null);
  const [suggestions, setSuggestions] = useState<DemoFindingSuggestion[]>([]);
  const [suggestionReason, setSuggestionReason] = useState<string | null>(null);
  const [skillComparison, setSkillComparison] = useState<DemoSkillComparison | null>(null);
  const [skillError, setSkillError] = useState<string | null>(null);
  const [skillOpen, setSkillOpen] = useState(false);
  const [optimizeBusy, setOptimizeBusy] = useState(false);
  const [optimizeError, setOptimizeError] = useState<string | null>(null);
  const [deleteTraces, setDeleteTraces] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const session = data?.session || null;
  const readiness = data?.readiness || null;
  const currentStep = session?.currentStep || 'access';
  const currentStatus = stepStatus(session, currentStep);
  const currentIndex = useMemo(() => STEPS.findIndex(item => item.key === currentStep), [currentStep]);
  const viewedStep = viewStep && STEPS.some(item => item.key === viewStep) ? viewStep : currentStep;
  const viewedIndex = STEPS.findIndex(item => item.key === viewedStep);
  const viewedStatus = stepStatus(session, viewedStep);
  const viewingCurrent = viewedStep === currentStep;
  const canSkip = viewedStep === 'optimize' && !session?.state.optimizePublishedVersion && !optimizeBusy;
  const usableClients = useMemo(
    () => (readiness?.clients || []).filter(client => client.status === 'online' && client.supportsDemo),
    [readiness],
  );

  const refresh = useCallback(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOAD_TIMEOUT_MS);
    try {
      const payload = await fetchDemoPayload(controller.signal);
      setData(payload);
      setLoadError(null);
      setLoadStatus(null);
      setSelectedClient(prev => prev || payload?.session?.clientId || payload?.readiness?.selectedClientId || '');
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOAD_TIMEOUT_MS);
    setLoadError(null);
    setLoadStatus(null);
    fetchDemoPayload(controller.signal)
      .then(payload => {
        if (cancelled) return;
        setData(payload);
        setSelectedClient(prev => prev || payload?.session?.clientId || payload?.readiness?.selectedClientId || '');
      })
      .catch(err => {
        if (cancelled) return;
        const status = typeof err?.status === 'number' ? err.status : null;
        setLoadStatus(status);
        setLoadError(controller.signal.aborted ? copy.loadTimeout : err instanceof Error ? err.message : copy.error);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [reloadToken, copy.loadTimeout, copy.error]);

  useEffect(() => {
    if (!session || currentStatus !== 'running') return;
    const timer = setInterval(() => {
      refresh().catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [session, currentStatus, refresh]);

  // 诊断在后台生成：页面轮询该接口，报告就绪后服务端自动冻结并推进步骤。
  const diagnosing = currentStep === 'diagnose' && currentStatus === 'running';
  const activeSessionId = session?.id || null;
  useEffect(() => {
    if (!activeSessionId || !diagnosing) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const response = await apiFetch(`/api/demo/coding/sessions/${activeSessionId}/diagnose`, { cache: 'no-store' });
        const payload = await response.json().catch(() => null);
        if (cancelled) return;
        if (payload?.session) setData(prev => (prev ? { ...prev, session: payload.session } : prev));
        if (payload?.mode === 'failed') setError(payload.message || copy.diagnosisFailed);
        if (payload?.mode === 'empty') setNotice(payload.message || copy.diagnosisEmpty);
      } catch {
        // 单次轮询失败不改变状态，下一轮继续。
      }
    };
    const timer = setInterval(() => { void poll(); }, 4000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activeSessionId, diagnosing, copy.diagnosisFailed, copy.diagnosisEmpty]);

  // Skill 前后对比：版本号变化时重新拉取，优化步骤与对比步骤共用。
  const skillKey = session
    ? `${session.id}|${session.state.initialSkillVersion ?? ''}|${session.state.optimizePublishedVersion ?? ''}`
    : '';
  useEffect(() => {
    if (!activeSessionId || !skillKey) return;
    let cancelled = false;
    apiFetch(`/api/demo/coding/sessions/${activeSessionId}/skills`, { cache: 'no-store' })
      .then(async response => {
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error?.message || `HTTP ${response.status}`);
        return payload;
      })
      .then(payload => {
        if (cancelled) return;
        if (payload?.skill) {
          setSkillComparison(payload.skill);
          setSkillError(null);
        }
      })
      .catch(err => {
        if (!cancelled) setSkillError(err instanceof Error ? err.message : copy.error);
      });
    return () => { cancelled = true; };
  }, [activeSessionId, skillKey, copy.error]);

  // 优化 Skill 不再让用户去工作台：进入步骤后自动发布改进版本。
  const optimizeAutoStarted = useRef(new Set<string>());
  const publishOptimization = useCallback(async () => {
    if (!activeSessionId) return;
    setOptimizeBusy(true);
    setOptimizeError(null);
    try {
      const response = await apiFetch(`/api/demo/coding/sessions/${activeSessionId}/optimize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error?.message || copy.error);
      if (payload?.skill) setSkillComparison(payload.skill);
      if (payload?.session) setData(prev => (prev ? { ...prev, session: payload.session } : prev));
      setNotice(payload?.published
        ? `${copy.optimizePublished}: ${payload.skillName} v${payload.version}`
        : `${copy.optimizeAlready}: v${payload.version}`);
    } catch (err) {
      setOptimizeError(err instanceof Error ? err.message : copy.error);
    } finally {
      setOptimizeBusy(false);
    }
  }, [activeSessionId, copy.error, copy.optimizePublished, copy.optimizeAlready]);
  const publishedVersion = session?.state.optimizePublishedVersion;
  useEffect(() => {
    if (!activeSessionId || currentStep !== 'optimize' || currentStatus !== 'awaiting_confirmation') return;
    if (publishedVersion) return;
    if (optimizeAutoStarted.current.has(activeSessionId)) return;
    optimizeAutoStarted.current.add(activeSessionId);
    void publishOptimization();
  }, [activeSessionId, currentStep, currentStatus, publishedVersion, publishOptimization]);

  useEffect(() => {
    if (!session || currentStep !== 'compare') return;
    let cancelled = false;
    setCompareError(null);
    apiFetch(`/api/demo/coding/sessions/${session.id}/compare`, { cache: 'no-store' })
      .then(async response => {
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error?.message || `HTTP ${response.status}`);
        return payload;
      })
      .then(payload => {
        if (cancelled) return;
        if (payload?.comparison) setComparison(payload.comparison);
        else setCompareError(copy.compareFailed);
      })
      .catch(err => {
        if (!cancelled) setCompareError(err instanceof Error ? err.message : copy.error);
      });
    return () => { cancelled = true; };
  }, [session, currentStep, compareToken, copy.compareFailed, copy.error]);

  useEffect(() => {
    if (!session || currentStep !== 'optimize') return;
    apiFetch(`/api/demo/coding/sessions/${session.id}/suggestions`)
      .then(response => response.json())
      .then(payload => {
        setSuggestions(Array.isArray(payload?.findings) ? payload.findings : []);
        setSuggestionReason(payload?.reason || null);
      })
      .catch(() => {});
  }, [session, currentStep]);

  // 步骤推进后自动跟随当前步骤；用户点历史步骤查看时不打断。
  useEffect(() => {
    setViewStep(session?.currentStep || null);
  }, [session?.id, session?.currentStep]);

  const post = useCallback(async (path: string, body: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(null);
    setFallback(null);
    try {
      const response = await apiFetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, ...(selectedClient ? { clientId: selectedClient } : {}) }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || copy.error);
      if (payload?.fallbackCommand) setFallback(payload.fallbackCommand);
      await refresh();
      return payload;
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.error);
      return null;
    } finally {
      setBusy(false);
    }
  }, [selectedClient, copy.error, refresh]);

  // 接入与模型检查是环境探测，不需要用户单独点校验：进入步骤后自动执行并确认。
  const autoChecked = useRef(new Set<string>());
  useEffect(() => {
    if (!session) return;
    if (currentStep !== 'access' && currentStep !== 'model') return;
    const status = stepStatus(session, currentStep);
    if (status === 'running' || status === 'failed') return;
    const key = `${session.id}:${currentStep}:${status}`;
    if (autoChecked.current.has(key)) return;
    autoChecked.current.add(key);
    const base = `/api/demo/coding/sessions/${session.id}/steps/${currentStep}`;
    if (status === 'idle') void post(`${base}/run`);
    else if (status === 'awaiting_confirmation') void post(`${base}/confirm`);
  }, [session, currentStep, post]);

  const createSession = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch('/api/demo/coding/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(selectedClient ? { clientId: selectedClient } : {}),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || copy.error);
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.error);
    } finally {
      setBusy(false);
    }
  }, [selectedClient, copy.error]);

  const runStep = useCallback(() => {
    if (!session) return;
    return post(`/api/demo/coding/sessions/${session.id}/steps/${currentStep}/run`);
  }, [session, currentStep, post]);

  const diagnose = useCallback(async () => {
    if (!session) return;
    const result = await post(`/api/demo/coding/sessions/${session.id}/diagnose`);
    if (result?.mode === 'empty') setNotice(result.message || copy.diagnosisEmpty);
  }, [session, post, copy.diagnosisEmpty]);

  const confirmStep = useCallback(() => {
    if (!session) return;
    return post(`/api/demo/coding/sessions/${session.id}/steps/${currentStep}/confirm`);
  }, [session, currentStep, post]);

  const skipStep = useCallback(() => {
    if (!session) return;
    return post(`/api/demo/coding/sessions/${session.id}/steps/${currentStep}/skip`, { reason: '用户跳过' });
  }, [session, currentStep, post]);

  const resetSession = useCallback(async () => {
    if (!session) return;
    if (deleteTraces && confirmText.trim() !== 'DELETE DEMO TRACES') {
      setError(copy.deleteConfirmRequired);
      return;
    }
    const result = await post(`/api/demo/coding/sessions/${session.id}/reset`, {
      deleteTraces,
      ...(deleteTraces ? { confirm: confirmText.trim() } : {}),
    });
    if (result) {
      setNotice(copy.resetDone);
      setDeleteTraces(false);
      setConfirmText('');
      await refresh();
    }
  }, [session, deleteTraces, confirmText, copy.deleteConfirmRequired, copy.resetDone, post, refresh]);

  const copyFallback = useCallback(async () => {
    if (!fallback) return;
    try {
      await navigator.clipboard.writeText(fallback);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }, [fallback]);

  // 未登录时不依赖软导航：直接整页跳到登录页，避免隧道/软导航失败后停在 401。
  const needsSignIn = !data && (loadStatus === 401 || loadStatus === 403 || (authReady && !user));
  useEffect(() => {
    if (!needsSignIn) return;
    window.location.replace(getApiUrl(`/login?returnTo=${encodeURIComponent('/demo/coding')}`));
  }, [needsSignIn]);

  if (!data) {
    if (needsSignIn) {
      return (
        <>
          <PageHeader variant="management" moduleLabel={copy.title} title={copy.title} />
          <PageContainer variant="wide" className="gap-5 bg-background">
            <section className="rounded-xl border border-border bg-card p-5 text-sm text-foreground-secondary shadow-sm">
              <p className="inline-flex items-center gap-2">
                <Loader2 className="size-4 animate-spin text-primary" />
                {copy.redirectingLogin}
              </p>
              <Link
                href={`/login?returnTo=${encodeURIComponent('/demo/coding')}`}
                className="mt-3 inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
              >
                {copy.signIn}
                <ArrowRight className="size-4" />
              </Link>
              <p className="mt-2 text-xs">{copy.signInHint}</p>
            </section>
          </PageContainer>
        </>
      );
    }
    return (
      <>
        <PageHeader variant="management" moduleLabel={copy.title} title={copy.title} />
        <PageContainer variant="wide" className="gap-5 bg-background">
          {loadError ? (
            <section className="rounded-xl border border-error-border bg-error-subtle p-5 text-sm text-error">
              <p className="font-medium">{copy.loadingFailed}</p>
              <p className="mt-2 break-words">{loadError}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setReloadToken(value => value + 1)}
                  className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-4 py-2 text-sm text-foreground"
                >
                  <RefreshCw className="size-4" />
                  {copy.retry}
                </button>
              </div>
            </section>
          ) : (
            <p className="inline-flex items-center gap-2 text-sm text-foreground-secondary">
              <Loader2 className="size-4 animate-spin" />
              {copy.loading}
            </p>
          )}
        </PageContainer>
      </>
    );
  }

  return (
    <>
      <PageHeader variant="management" moduleLabel={copy.title} title={copy.title} />
      <PageContainer variant="wide" className="gap-5 bg-background">
        <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
          <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-primary-border bg-primary-subtle px-2.5 py-1 text-xs font-medium text-primary">
            <Sparkles className="size-3.5" />
            {copy.kicker}
          </div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">{copy.title}</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-foreground-secondary">{copy.description}</p>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="text-xs text-foreground-secondary">
              <span className="mb-1 block font-medium">{copy.client}</span>
              <select
                className="min-w-64 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={selectedClient}
                onChange={event => setSelectedClient(event.target.value)}
                disabled={Boolean(session)}
              >
                <option value="">{zh ? '自动选择' : 'Auto select'}</option>
                {usableClients.map(client => (
                  <option key={client.clientId} value={client.clientId}>
                    {client.hostname || client.clientId}{client.hasOpenCode ? '' : ' (no OpenCode)'}
                  </option>
                ))}
              </select>
            </label>
            {(!session || session.status === 'completed') && (
              <button
                type="button"
                onClick={createSession}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                {copy.create}
              </button>
            )}
          </div>
          {readiness && (
            <div className="mt-3 flex flex-wrap gap-3 text-xs text-foreground-secondary">
              <span className={readiness.access.ready ? 'text-primary' : ''}>
                {zh ? '接入' : 'Access'}: {readiness.access.ready ? copy.passed : readiness.access.reason}
              </span>
              <span className={readiness.model.ready ? 'text-primary' : ''}>
                {zh ? '分析模型' : 'Analysis model'}: {readiness.model.ready ? copy.passed : readiness.model.reason}
              </span>
            </div>
          )}
        </section>

        {error && <div className="rounded-lg border border-error-border bg-error-subtle px-4 py-3 text-sm text-error">{error}</div>}
        {notice && <div className="rounded-lg border border-border bg-background-secondary px-4 py-3 text-sm text-foreground-secondary">{notice}</div>}

        {session && (
          <>
            <nav className="shrink-0 overflow-x-auto rounded-xl border border-border bg-card px-2 py-3 shadow-sm" aria-label={copy.title}>
              <ol className="flex min-w-max items-center">
                {STEPS.map((item, index) => {
                  const status = stepStatus(session, item.key);
                  const isCurrent = item.key === currentStep;
                  const viewable = index <= currentIndex;
                  const active = item.key === viewedStep;
                  return (
                    <li key={item.key} className="flex items-center">
                      {index > 0 && (
                        <span className={cn('mx-1 h-px w-6 sm:w-10', index <= currentIndex ? 'bg-primary' : 'bg-border')} aria-hidden />
                      )}
                      <button
                        type="button"
                        onClick={() => setViewStep(item.key)}
                        disabled={!viewable}
                        aria-current={isCurrent ? 'step' : undefined}
                        className={cn(
                          'flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                          active ? 'bg-primary-subtle' : '',
                          viewable ? 'hover:bg-background-secondary' : 'cursor-default opacity-50',
                        )}
                      >
                        <StatusIcon status={status} />
                        <span className="min-w-0">
                          <span className={cn('block whitespace-nowrap', active || isCurrent ? 'font-semibold text-primary' : 'text-foreground-secondary')}>
                            {zh ? item.zh : item.en}
                          </span>
                          <span className="block whitespace-nowrap text-[10px] text-foreground-muted">
                            {copy.status[status as keyof typeof copy.status] || status}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>

            <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-foreground-muted">
                    {zh ? '步骤' : 'Step'} {viewedIndex + 1}/{STEPS.length}
                    {!viewingCurrent && (zh ? ' · 查看记录' : ' · History')}
                  </div>
                  <h3 className="mt-1 text-lg font-semibold text-foreground">
                    {zh ? STEPS[viewedIndex]?.zh : STEPS[viewedIndex]?.en}
                  </h3>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background-secondary px-2.5 py-1 text-xs text-foreground-secondary">
                  <StatusIcon status={viewedStatus} />
                  {copy.status[viewedStatus as keyof typeof copy.status] || viewedStatus}
                </span>
              </div>

              <div className="mt-4">
                <StepBody
                  step={viewedStep}
                  session={session}
                  copy={copy}
                  zh={zh}
                  comparison={comparison}
                  comparisonError={compareError}
                  onRetryComparison={() => setCompareToken(value => value + 1)}
                  suggestions={suggestions}
                  suggestionReason={suggestionReason}
                  skill={skillComparison}
                  skillError={skillError}
                  optimizeBusy={optimizeBusy}
                  optimizeError={optimizeError}
                  onRetryOptimize={publishOptimization}
                  onOpenSkill={() => setSkillOpen(true)}
                />
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-2">
                {!viewingCurrent ? (
                  <>
                    <span className="text-xs text-foreground-secondary">
                      {zh ? '正在查看已完成的步骤' : 'Viewing a previous step'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setViewStep(currentStep)}
                      className="inline-flex items-center gap-2 rounded-md border border-border px-4 py-2 text-sm text-foreground"
                    >
                      <ArrowRight className="size-4" />
                      {zh ? '回到当前步骤' : 'Back to current step'}
                    </button>
                  </>
                ) : (
                  <>
                    {(viewedStep === 'baseline' || viewedStep === 'round1' || viewedStep === 'round2') && (
                      currentStatus === 'running' ? (
                        <span className="inline-flex items-center gap-2 text-sm text-foreground-secondary">
                          <Loader2 className="size-4 animate-spin" />
                          {zh ? '执行中…' : 'Running…'}
                        </span>
                      ) : currentStatus === 'awaiting_confirmation' ? (
                        <button type="button" onClick={confirmStep} disabled={busy} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                          {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                          {copy.continue}
                        </button>
                      ) : (
                        <button type="button" onClick={runStep} disabled={busy} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                          {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                          {currentStatus === 'failed' ? copy.retry : copy.run}
                        </button>
                      )
                    )}

                    {viewedStep === 'optimize' && currentStatus === 'awaiting_confirmation' && (
                      <button type="button" onClick={confirmStep} disabled={busy || optimizeBusy} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                        {busy || optimizeBusy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                        {copy.continue}
                      </button>
                    )}

                    {viewedStep === 'diagnose' && (
                      currentStatus === 'awaiting_confirmation' ? (
                        <button type="button" onClick={confirmStep} disabled={busy} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                          {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                          {copy.continue}
                        </button>
                      ) : currentStatus === 'running' ? (
                        <span className="inline-flex items-center gap-2 text-sm text-foreground-secondary">
                          <Loader2 className="size-4 animate-spin" />
                          {copy.diagnosing}
                        </span>
                      ) : (
                        <button type="button" onClick={diagnose} disabled={busy} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                          {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                          {currentStatus === 'failed' ? copy.diagnoseRetry : copy.diagnose}
                        </button>
                      )
                    )}

                    {(viewedStep === 'access' || viewedStep === 'model') && currentStatus === 'failed' && (
                      <button type="button" onClick={runStep} disabled={busy} className="inline-flex items-center gap-2 rounded-md border border-border px-4 py-2 text-sm text-foreground disabled:opacity-50">
                        <RefreshCw className="size-4" />
                        {copy.check}
                      </button>
                    )}

                    {canSkip && currentStatus !== 'running' && (
                      <button type="button" onClick={skipStep} disabled={busy} className="inline-flex items-center gap-2 rounded-md border border-border px-4 py-2 text-sm text-foreground-secondary disabled:opacity-50">
                        <SkipForward className="size-4" />
                        {copy.skip}
                      </button>
                    )}
                  </>
                )}
              </div>

              {fallback && (
                <div className="mt-4 rounded-lg border border-border bg-background-secondary p-4">
                  <p className="text-xs text-foreground-secondary">{copy.noClient}</p>
                  <div className="mt-2 flex items-start gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-md bg-card px-3 py-2 text-xs text-foreground">{fallback}</code>
                    <button type="button" onClick={copyFallback} className="shrink-0 rounded-md border border-border px-3 py-2 text-xs text-foreground">
                      {copied ? copy.copyDone : copy.copy}
                    </button>
                  </div>
                </div>
              )}
            </section>

            <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-foreground">{copy.reset}</h3>
              <p className="mt-1 text-xs text-foreground-secondary">{copy.deleteHint}</p>
              <label className="mt-3 flex items-center gap-2 text-sm text-foreground">
                <input type="checkbox" checked={deleteTraces} onChange={event => setDeleteTraces(event.target.checked)} />
                {copy.resetDelete}
              </label>
              {deleteTraces && (
                <input
                  className="mt-2 w-full max-w-md rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                  placeholder={copy.resetConfirm}
                  value={confirmText}
                  onChange={event => setConfirmText(event.target.value)}
                />
              )}
              <button type="button" onClick={resetSession} disabled={busy} className="mt-3 inline-flex items-center gap-2 rounded-md border border-border px-4 py-2 text-sm text-foreground disabled:opacity-50">
                <RefreshCw className="size-4" />
                {copy.reset}
              </button>
            </section>
          </>
        )}
      </PageContainer>
      {skillOpen && skillComparison && (
        <SkillDiffModal skill={skillComparison} copy={copy} zh={zh} onClose={() => setSkillOpen(false)} />
      )}
    </>
  );
}

interface StepBodyProps {
  step: DemoStep;
  session: DemoSessionView;
  copy: typeof COPY.zh;
  zh: boolean;
  comparison: DemoComparison | null;
  comparisonError: string | null;
  onRetryComparison: () => void;
  suggestions: DemoFindingSuggestion[];
  suggestionReason: string | null;
  skill: DemoSkillComparison | null;
  skillError: string | null;
  optimizeBusy: boolean;
  optimizeError: string | null;
  onRetryOptimize: () => void;
  onOpenSkill: () => void;
}

function formatNumber(value: number | null | undefined, missing: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return missing;
  return String(value);
}

function formatCost(value: number | null | undefined, missing: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return missing;
  return `$${value.toFixed(4)}`;
}

function skillVersions(skill: DemoSkillComparison) {
  const initial = skill.versions.find(item => item.version === skill.initialVersion) || skill.versions[0] || null;
  const current = skill.versions.find(item => item.version === skill.currentVersion) || initial;
  return { initial, current, changed: Boolean(initial && current && initial.version !== current.version) };
}

function SkillCompareCard({
  skill, skillError, copy, zh, onOpen,
}: {
  skill: DemoSkillComparison | null;
  skillError: string | null;
  copy: typeof COPY.zh;
  zh: boolean;
  onOpen: () => void;
}) {
  if (skillError) {
    return <div className="rounded-lg border border-error-border bg-error-subtle p-3 text-xs text-error">{skillError}</div>;
  }
  if (!skill) return null;
  const { initial, current, changed } = skillVersions(skill);
  const diff = changed ? buildSkillDiff(initial?.content || '', current?.content || '') : { added: 0, removed: 0 };
  return (
    <div className="rounded-lg border border-border bg-background-secondary p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Diff className="size-3.5 text-primary" />
          {copy.skillCompare} · {skill.skillName}
        </p>
        <span className="text-[11px] text-foreground-muted">
          {initial ? `v${initial.version}` : copy.missing} → {current ? `v${current.version}` : copy.missing}
          {changed ? ` · +${diff.added} / -${diff.removed}` : ` · ${copy.skillUnchanged}`}
        </span>
      </div>
      {changed ? (
        <p className="mt-1 text-xs text-foreground-secondary">
          {current?.changeLog || (zh ? '已生成优化版本' : 'Optimized version published')}
        </p>
      ) : (
        <p className="mt-1 text-xs text-foreground-secondary">{copy.skillNotOptimized}</p>
      )}
      <button
        type="button"
        onClick={onOpen}
        disabled={!changed}
        className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs text-foreground disabled:opacity-50"
      >
        <Diff className="size-3.5" />
        {copy.viewSkillDiff}
      </button>
    </div>
  );
}

function SkillDiffModal({
  skill, copy, zh, onClose,
}: {
  skill: DemoSkillComparison;
  copy: typeof COPY.zh;
  zh: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const { initial, current } = skillVersions(skill);
  const diff = buildSkillDiff(initial?.content || '', current?.content || '');
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{copy.skillCompare} · {skill.skillName}</p>
            <p className="mt-0.5 text-xs text-foreground-secondary">
              {initial ? `v${initial.version} · ${copy.skillInitial}` : copy.missing}
              {' → '}
              {current ? `v${current.version} · ${copy.skillCurrent}` : copy.missing}
              {` · +${diff.added} / -${diff.removed}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.close}
            className="shrink-0 rounded-md border border-border p-1.5 text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-background p-3 font-mono text-[11px] leading-5">
          {diff.lines.length ? diff.lines.map((line, index) => (
            <div
              key={index}
              className={cn(
                'whitespace-pre-wrap break-all px-2',
                line.kind === 'added' ? 'bg-primary-subtle text-foreground'
                  : line.kind === 'removed' ? 'bg-error-subtle text-foreground-secondary'
                    : 'text-foreground-secondary',
              )}
            >
              <span className="mr-2 select-none text-foreground-muted">
                {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
              </span>
              {line.text || ' '}
            </div>
          )) : <p className="p-3 text-foreground-secondary">{copy.skillUnchanged}</p>}
        </div>
        <div className="border-t border-border px-4 py-2 text-[11px] text-foreground-muted">
          {zh ? '新增行以绿色标记，删除行以红色标记。' : 'Added lines are green, removed lines are red.'}
        </div>
      </div>
    </div>
  );
}

function RunningBlock({ copy }: { copy: typeof COPY.zh }) {
  return (
    <div className="rounded-lg border border-border bg-background-secondary p-3 text-xs text-foreground-secondary">
      <p className="inline-flex items-center gap-2 text-sm text-foreground">
        <Loader2 className="size-4 animate-spin text-primary" />
        {copy.runningStep}
      </p>
      <p className="mt-1">{copy.runningHint}</p>
    </div>
  );
}

function AcceptanceBlock({ run, copy }: { run: ReturnType<typeof latestRun>; copy: typeof COPY.zh }) {
  if (!run) return <p className="text-sm text-foreground-secondary">{copy.notRun}</p>;
  const acceptance = run.acceptance;
  if (!acceptance) return <p className="text-sm text-foreground-secondary">{copy.notRun}</p>;
  if (acceptance.harnessError) {
    return (
      <div className="rounded-lg border border-error-border bg-error-subtle p-3 text-xs text-error">
        <p className="font-medium">{copy.harness}</p>
        <pre className="mt-2 whitespace-pre-wrap break-all">{acceptance.harnessError}</pre>
      </div>
    );
  }
  const failed = acceptance.assertions.filter(item => item.status === 'failed');
  return (
    <div className="space-y-3 text-sm">
      <p className={acceptance.passed ? 'text-primary' : 'text-error'}>
        {copy.acceptance}: {acceptance.passed ? copy.passed : copy.failedAcceptance}
      </p>
      {failed.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium text-foreground-secondary">{copy.symptoms}</p>
          <ul className="space-y-1">
            {failed.map(item => (
              <li key={item.id} className="rounded-md border border-border bg-background-secondary px-3 py-2 text-xs text-foreground">
                {item.symptom || item.id}
              </li>
            ))}
          </ul>
        </div>
      )}
      {acceptance.regressions.length > 0 && (
        <p className="text-xs text-error">{copy.regressions}: {acceptance.regressions.join(', ')}</p>
      )}
      {acceptance.passed && <p className="text-xs text-foreground-secondary">{copy.noSymptoms}</p>}
    </div>
  );
}

function StepBody({
  step, session, copy, zh, comparison, comparisonError, onRetryComparison,
  suggestions, suggestionReason, skill, skillError, optimizeBusy, optimizeError, onRetryOptimize, onOpenSkill,
}: StepBodyProps) {
  if (step === 'access') {
    const status = session.state.steps.access?.status;
    return (
      <div className="space-y-3 text-sm text-foreground-secondary">
        <p>
          {zh
            ? '进入示例后自动检查客户端接入与首条 Trace，不需要单独操作。'
            : 'Client connection and the first trace are checked automatically when the session starts.'}
        </p>
        {status === 'failed' ? (
          <div className="rounded-lg border border-error-border bg-error-subtle p-3 text-xs text-error">
            <p>{session.state.steps.access?.errorMessage || (zh ? '尚未收到 Trace' : 'No trace received yet')}</p>
            <Link href="/accessconfig/install" className="mt-2 inline-flex items-center gap-1 font-medium text-primary">
              {copy.install} <ArrowRight className="size-3.5" />
            </Link>
          </div>
        ) : (
          <p className="text-primary">{zh ? '已接入' : 'Connected'}</p>
        )}
      </div>
    );
  }
  if (step === 'model') {
    const status = session.state.steps.model?.status;
    return (
      <div className="space-y-3 text-sm text-foreground-secondary">
        <p>
          {zh
            ? '自动检查平台分析模型是否已注册；缺失时在这里给出配置入口。'
            : 'Checks whether the platform analysis model is registered and links to configuration when missing.'}
        </p>
        {status === 'failed' ? (
          <div className="rounded-lg border border-error-border bg-error-subtle p-3 text-xs text-error">
            <p>{session.state.steps.model?.errorMessage || (zh ? '缺少分析模型配置' : 'No analysis model configured')}</p>
            <Link href="/modelconfig/registry" className="mt-2 inline-flex items-center gap-1 font-medium text-primary">
              {copy.modelRegistry} <ArrowRight className="size-3.5" />
            </Link>
          </div>
        ) : (
          <p className="text-primary">{zh ? '模型已就绪' : 'Model ready'}</p>
        )}
      </div>
    );
  }
  if (step === 'baseline') {
    const running = stepStatus(session, 'baseline') === 'running';
    return (
      <div className="space-y-3">
        <p className="text-sm text-foreground-secondary">{copy.baselineHint}</p>
        {running ? (
          <RunningBlock copy={copy} />
        ) : (
          <AcceptanceBlock run={latestRun(session, 'baseline')} copy={copy} />
        )}
      </div>
    );
  }
  if (step === 'round1' || step === 'round2') {
    const run = latestRun(session, step);
    const running = stepStatus(session, step) === 'running';
    return (
      <div className="space-y-3">
        <p className="text-sm text-foreground-secondary">{copy.roundHint}</p>
        {running ? (
          <RunningBlock copy={copy} />
        ) : (
          <>
            <AcceptanceBlock run={run} copy={copy} />
            {run?.taskId ? (
              <Link href={`/trace?taskId=${encodeURIComponent(run.taskId)}`} className="inline-flex items-center gap-1 text-sm text-primary">
                {copy.openTrace} <ArrowRight className="size-3.5" />
              </Link>
            ) : run ? (
              <p className="text-xs text-foreground-secondary">{copy.tracePending}</p>
            ) : null}
          </>
        )}
      </div>
    );
  }
  if (step === 'diagnose') {
    const run = latestRun(session, 'round1');
    const status = stepStatus(session, 'diagnose');
    return (
      <div className="space-y-3 text-sm text-foreground-secondary">
        <p>{copy.diagnoseHint}</p>
        {status === 'running' ? (
          <div className="rounded-lg border border-border bg-background-secondary p-3 text-xs">
            <p className="inline-flex items-center gap-2 text-foreground">
              <Loader2 className="size-3.5 animate-spin text-primary" />
              {copy.diagnosing}
            </p>
            <p className="mt-1">{copy.diagnosingHint}</p>
          </div>
        ) : status === 'failed' ? (
          <div className="rounded-lg border border-error-border bg-error-subtle p-3 text-xs text-error">
            <p className="font-medium">{copy.diagnosisFailed}</p>
            <p className="mt-1 break-words">{session.state.steps.diagnose?.errorMessage}</p>
          </div>
        ) : null}
        {status === 'awaiting_confirmation' && !session.state.diagnosisRunId && (
          <p className="text-xs">{copy.diagnosisEmpty}</p>
        )}
        {session.state.diagnosisRunId && (
          <p className="text-xs">{zh ? '已冻结诊断报告' : 'Diagnosis report frozen'}: {session.state.diagnosisRunId}</p>
        )}
        {run?.executionId && (
          <Link href={`/fault?taskId=${encodeURIComponent(run.executionId)}`} className="inline-flex items-center gap-1 text-primary">
            {copy.openFault} <ArrowRight className="size-3.5" />
          </Link>
        )}
      </div>
    );
  }
  if (step === 'optimize') {
    return (
      <div className="space-y-3 text-sm text-foreground-secondary">
        <p>{copy.optimizeAutoHint}</p>
        {optimizeBusy ? (
          <div className="rounded-lg border border-border bg-background-secondary p-3 text-xs">
            <p className="inline-flex items-center gap-2 text-foreground">
              <Loader2 className="size-3.5 animate-spin text-primary" />
              {copy.optimizeRunning}
            </p>
          </div>
        ) : optimizeError ? (
          <div className="rounded-lg border border-error-border bg-error-subtle p-3 text-xs text-error">
            <p className="font-medium">{copy.optimizeFailed}</p>
            <p className="mt-1 break-words">{optimizeError}</p>
            <button
              type="button"
              onClick={onRetryOptimize}
              className="mt-2 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground"
            >
              <RefreshCw className="size-3.5" />
              {copy.optimizeRetry}
            </button>
          </div>
        ) : session.state.optimizePublishedVersion ? (
          <p className="inline-flex items-center gap-1.5 text-primary">
            <CheckCircle2 className="size-3.5" />
            {copy.optimizePublished}: v{session.state.optimizePublishedVersion}
          </p>
        ) : null}
        <SkillCompareCard skill={skill} skillError={skillError} copy={copy} zh={zh} onOpen={onOpenSkill} />
        {suggestions.length > 0 ? (
          <div>
            <p className="mb-1 text-xs font-medium text-foreground-secondary">{copy.suggestions}</p>
            <ul className="space-y-2">
              {suggestions.map(item => (
                <li key={item.id} className="rounded-md border border-border bg-background-secondary px-3 py-2 text-xs text-foreground">
                  <p className="font-medium">{item.summary}</p>
                  <p className="mt-1 text-foreground-secondary">{item.correctionGuidance}</p>
                </li>
              ))}
            </ul>
          </div>
        ) : <p>{suggestionReason || copy.noSuggestions}</p>}
      </div>
    );
  }
  if (step === 'compare' && comparison) {
    return (
      <div className="space-y-4">
        <SkillCompareCard skill={skill} skillError={skillError} copy={copy} zh={zh} onOpen={onOpenSkill} />
        <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-foreground-secondary">
              <th className="py-2 pr-3 font-medium">{zh ? '指标' : 'Metric'}</th>
              {comparison.columns.map(column => (
                <th key={column.key} className="py-2 pr-3 font-medium">{column.label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="text-foreground">
            <tr className="border-b border-border">
              <td className="py-2 pr-3 text-foreground-secondary">{copy.symptoms}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">
                  {column.acceptance.symptomIds.length}
                  {column.acceptance.regressions.length > 0 ? ` (+${column.acceptance.regressions.length} ${copy.regressions})` : ''}
                </td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <td className="py-2 pr-3 text-foreground-secondary">{copy.acceptance}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">
                  {column.acceptance.passed === null ? copy.missing : column.acceptance.passed ? copy.passed : copy.failedAcceptance}
                </td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <td className="py-2 pr-3 text-foreground-secondary">{zh ? '诊断发现' : 'Findings'}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">{formatNumber(column.findings.total, copy.missing)}</td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <td className="py-2 pr-3 text-foreground-secondary">{copy.tokens}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">{formatNumber(column.usage.tokens, copy.missing)}</td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <td className="py-2 pr-3 text-foreground-secondary">{copy.cost}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">{formatCost(column.usage.cost, copy.missing)}</td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <td className="py-2 pr-3 text-foreground-secondary">{copy.latency}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">{formatNumber(column.usage.latencyMs, copy.missing)}</td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <td className="py-2 pr-3 text-foreground-secondary">{copy.invalid}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">{formatNumber(column.usage.invalidTokens, copy.missing)} / {formatCost(column.usage.invalidCost, copy.missing)}</td>
              ))}
            </tr>
            <tr>
              <td className="py-2 pr-3 text-foreground-secondary">{copy.trace}</td>
              {comparison.columns.map(column => (
                <td key={column.key} className="py-2 pr-3">
                  {column.trace.executionId ? (
                    <Link href={`/trace?executionId=${encodeURIComponent(column.trace.executionId)}`} className="text-primary">
                      {zh ? '查看' : 'Open'}
                    </Link>
                  ) : copy.missing}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
        <p className="mt-3 text-xs text-foreground-secondary">{comparison.invalidConsumptionRule}</p>
        </div>
      </div>
    );
  }
  if (step === 'compare') {
    if (comparisonError) {
      return (
        <div className="rounded-lg border border-error-border bg-error-subtle p-3 text-sm text-error">
          <p className="font-medium">{copy.compareFailed}</p>
          <p className="mt-1 break-words">{comparisonError}</p>
          <button
            type="button"
            onClick={onRetryComparison}
            className="mt-2 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground"
          >
            <RefreshCw className="size-3.5" />
            {copy.retry}
          </button>
        </div>
      );
    }
    return (
      <p className="inline-flex items-center gap-2 text-sm text-foreground-secondary">
        <Loader2 className="size-4 animate-spin" />
        {copy.loading}
      </p>
    );
  }
  return null;
}


