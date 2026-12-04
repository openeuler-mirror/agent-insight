'use client';

import { safeUUID } from '@/lib/safe-uuid';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, AtSign, ChevronDown, ChevronRight, Clock, GitBranch, History, PanelLeft, Plus, Search, Sparkles, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AgentDebugCapabilitySheet } from './AgentDebugCapabilitySheet';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import { createFaultTraceClient, type FaultTraceNode } from '@/lib/api/fault-trace';
import { createFaultHistoryClient, type DiagnosisConversation, type DiagnosisSessionSummary, type ObservedExecution } from '@/lib/api/fault-history';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import { DiagnosisConversationForm, type DiagnosisComposerHandle, type SavedDiagnosisExchange } from './DiagnosisConversationForm';
import { DiagnosisChatMessage } from './DiagnosisChatMessage';
import { AgentDebugPanel } from './AgentDebugPanel';
import { formatDurationMs, formatTraceOffset } from '@/lib/trace-duration';
import { spanText } from '@/lib/observation/trace-detail';
import { TracePayload } from '@/components/observation/TracePayload';
import { diagnosisFormHref } from '@/lib/diagnosis-navigation';

const evidence = createFaultTraceClient();
const sessions = createFaultHistoryClient();
const emptyNodes = new Map<string, FaultTraceNode>();
function conversationTitle(messages: DiagnosisConversation['messages'], limit: number) {
  const text = messages.find(message => message.role === 'user' && message.content.trim())?.content.trim();
  return text && Array.from(text).slice(0, limit).join('');
}

const badgeClass = { llm: 'ai-badge-b', tool: 'ai-badge-b', skill: 'ai-badge-g', agent: 'ai-badge-b', task: 'ai-badge-gr',
  flow: 'ai-badge-y', system: 'ai-badge-gr', span: 'ai-badge-gr', message: 'ai-badge-gr' };

export interface FaultExecutionReport {
  href: string;
  traceIds: ReadonlySet<string>;
  render(locateSpan?: (traceId: string, spanId: string) => boolean): ReactNode;
}

function NodeTag({ kind }: { kind: FaultTraceNode['kind'] }) {
  return <span className={`ai-badge ${badgeClass[kind]} shrink-0 font-mono text-[9px]`}>{kind.toUpperCase()}</span>;
}

const treeIndent = 14;
const maxVisibleDepth = 8;

interface FaultTraceTreeRow {
  node: FaultTraceNode;
  step: number;
  depth: number;
  guides: readonly boolean[];
  isLast: boolean;
}

function compactTokens(tokens: number) {
  if (tokens >= 1_000_000) return (tokens / 1_000_000).toFixed(2) + 'M';
  if (tokens >= 1_000) return (tokens / 1_000).toFixed(1) + 'K';
  return String(tokens);
}

function FaultTraceRow({ row, hasChildren, expanded, searching, highlighted, referenceDisabled, onToggle, onOpen, onQuote }: {
  row: FaultTraceTreeRow;
  hasChildren: boolean;
  expanded: boolean;
  searching: boolean;
  highlighted: boolean;
  referenceDisabled: boolean;
  onToggle(): void;
  onOpen(): void;
  onQuote(): void;
}) {
  const { t, localeTag } = useI18n();
  const { node, depth, guides, isLast, step } = row;
  const connectorLeft = (depth - 1) * treeIndent + 8;
  const number = '#' + step;
  const status = node.failed ? 'bg-error ring-error-subtle'
    : node.durationMs !== undefined ? 'bg-success ring-success-subtle' : 'bg-foreground-muted ring-background-secondary';
  return <li id={'diagnosis-node-' + node.id}
    className={`group relative mx-1 my-px flex min-w-0 items-center gap-[5px] rounded-md border px-2 py-1 transition-colors hover:bg-background-secondary ${highlighted
      ? 'border-primary-border bg-primary-subtle' : node.failed ? 'border-error-border' : 'border-transparent'}`}
    style={{ paddingInlineStart: 4 + depth * treeIndent }}>
    {guides.slice(0, depth - 1).map((continues, level) => continues && <span key={level} aria-hidden
      className="pointer-events-none absolute inset-y-0 w-px bg-border" style={{ insetInlineStart: level * treeIndent + 8 }} />)}
    {depth > 0 && <>
      <span aria-hidden className="pointer-events-none absolute top-0 w-px bg-border"
        style={{ insetInlineStart: connectorLeft, height: isLast ? '50%' : '100%' }} />
      <span aria-hidden className="pointer-events-none absolute top-1/2 h-px w-2 bg-border" style={{ insetInlineStart: connectorLeft }} />
    </>}
    {hasChildren ? <button type="button" disabled={searching} aria-expanded={expanded} aria-label={node.name}
      className="grid size-3.5 shrink-0 place-items-center text-foreground-muted" onClick={onToggle}>
      {expanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
    </button> : <span className="size-3.5 shrink-0" />}
    <button type="button" title={node.name} onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-[5px] text-left">
      <span aria-label={node.failed ? t('diagnosis.parity.nodeError') : node.durationMs !== undefined ? t('diagnosis.parity.nodeSuccess') : undefined}
        role={node.failed || node.durationMs !== undefined ? 'img' : undefined} className={`size-[7px] shrink-0 rounded-full ring-2 ${status}`} />
      <span title={t('diagnosis.parity.traceNodeNumber', { number })} className={`w-[28px] shrink-0 text-right font-mono text-[9.5px] font-bold tabular-nums ${highlighted ? 'text-primary' : 'text-foreground-muted'}`}>{number}</span>
      <NodeTag kind={node.kind} />
      <span className={`flex-1 truncate text-[11.5px] font-medium ${node.failed ? 'text-error' : 'text-foreground'}`}>{node.name}</span>
      {node.failed && <span title={node.reason || t('diagnosis.parity.faultDetail')} className="shrink-0 text-warning">
        <TriangleAlert size={11} aria-hidden /><span className="sr-only">{t('diagnosis.parity.faultDetail')}</span>
      </span>}
      {!!node.usage?.total && <span className="shrink-0 font-mono text-[9.5px] text-foreground-muted">{compactTokens(node.usage.total)}</span>}
      {node.durationMs !== undefined && <span className="shrink-0 font-mono text-[9.5px] text-foreground-muted">{formatDurationMs(node.durationMs, localeTag)}</span>}
    </button>
    <button type="button" aria-label={t('diagnosis.diagnosis-conversation-form.reference-span') + ` ${node.name}`}
      className="grid size-[18px] shrink-0 place-items-center rounded border border-transparent text-foreground-muted hover:border-border hover:bg-card hover:text-primary disabled:opacity-40 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100"
      disabled={referenceDisabled} onClick={onQuote}><AtSign size={10} aria-hidden /></button>
  </li>;
}

function SessionStat({ label, value, warning }: { label: string; value: string; warning?: boolean }) {
  return <div className="shrink-0 border-l border-border px-3.5 text-center">
    <div className="mb-[3px] text-[9.5px] font-bold tracking-widest text-foreground-muted uppercase">{label}</div>
    <div className={`font-mono text-[15px] leading-none font-bold ${warning ? 'text-warning' : 'text-foreground'}`}>{value}</div>
  </div>;
}

function FaultNodeDialog({ node, executionStartedAt, close, quote }: {
  node: FaultTraceNode;
  executionStartedAt: string;
  close(): void;
  quote(): void;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const executionMs = Date.parse(executionStartedAt);
  const executionStart = Number.isFinite(executionMs) ? BigInt(executionMs) * 1_000_000n : undefined;
  const offset = formatTraceOffset(node.startTimeUnixNano, executionStart);
  const tokens = (count: number | undefined) => count && count > 0 ? compactTokens(count) : undefined;
  const stats = [
    [t('diagnosis.fault-history.duration'), node.durationMs === undefined ? undefined : formatDurationMs(node.durationMs, localeTag)],
    ['Tokens', tokens(node.usage?.total)],
    ['IN', tokens(node.usage?.input)],
    ['OUT', tokens(node.usage?.output)],
    [t('diagnosis.parity.nodeOffset'), node.durationMs === undefined ? offset : undefined],
  ].filter(([, value]) => value !== undefined);
  const { attributes } = node;
  const hasAttributes = Boolean(node.parentId) || Object.keys(attributes).length > 0;
  const inputPreview = ['tool', 'skill', 'task'].includes(node.kind) && node.input
    ? node.input.length > 160 ? node.input.slice(0, 160) + '…' : node.input
    : undefined;
  const metadata = [
    spanText(attributes['gen_ai.provider.name'], attributes['gen_ai.system'], attributes.providerID),
    spanText(attributes['gen_ai.request.model'], attributes['gen_ai.response.model'], attributes.model),
    inputPreview,
  ].filter(Boolean).join(' · ');
  const status = node.failed ? ['nodeError', 'bg-error-subtle text-error']
    : node.status === 'running' ? ['nodeRunning', 'bg-primary-subtle text-primary']
      : node.status === 'skipped' ? ['nodeSkipped', 'bg-background-secondary text-foreground-muted']
        : node.durationMs !== undefined ? ['nodeSuccess', 'bg-success-subtle text-success'] : undefined;

  function dismiss() {
    dialog.current?.close();
    close();
  }

  return <dialog ref={dialog} aria-labelledby="diagnosis-node-title"
    onClose={event => { if (event.target === event.currentTarget) close(); }}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      dismiss();
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) {
        dismiss();
      }
    }}
    className="m-auto max-h-[calc(100dvh-80px)] w-[min(540px,calc(100%_-_40px))] overflow-auto overscroll-contain rounded-[14px] border border-border bg-card px-[22px] py-5 text-foreground shadow-2xl backdrop:bg-black/35 backdrop:backdrop-blur-[2px]">
    <div className="mb-3.5 flex items-start gap-2.5">
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <NodeTag kind={node.kind} />
          {status && <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${status[1]}`}>
            <span className="size-1.5 rounded-full bg-current" aria-hidden />
            {t(`diagnosis.parity.${status[0]}`)}
          </span>}
        </div>
        <h2 id="diagnosis-node-title" className="break-words text-[15px] font-bold leading-tight">{node.name}</h2>
        <p className="mt-0.5 break-all font-mono text-[11px] text-foreground-muted">{node.id}</p>
      </div>
      <Button variant="outline" size="sm" onClick={() => {
        dismiss();
        quote();
      }}><AtSign size={13} />{t('diagnosis.diagnosis-conversation-form.reference-span')}</Button>
      <Button variant="outline" size="icon" className="size-7 shrink-0 bg-background-secondary"
        onClick={dismiss} aria-label={t('common.close')}><X size={14} /></Button>
    </div>
    {stats.length > 0 && <dl className="mb-4 grid grid-flow-col divide-x divide-border overflow-hidden rounded-lg border border-border bg-background-secondary">
      {stats.map(([label, value]) => <div key={label} className="px-3 py-2">
        <dt className="mb-0.5 text-[10px] font-semibold tracking-wide text-foreground-muted uppercase">{label}</dt>
        <dd className="font-mono text-sm font-bold">{value}</dd>
      </div>)}
    </dl>}
    {node.failed && node.reason && <div className="mb-3.5 rounded-lg border border-error-border bg-error-subtle px-3 py-2.5 text-error">
      <p className="mb-1.5 text-[10px] font-bold tracking-wide uppercase">{t('diagnosis.parity.faultDetail')}</p>
      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">{node.reason}</p>
    </div>}
    <div className="space-y-3.5">
      {(metadata || hasAttributes) && <section>
        <h3 className="mb-1.5 text-[10px] font-bold tracking-wide text-foreground-muted uppercase">{t('diagnosis.parity.nodeMetadata')}</h3>
        {metadata && <p className="rounded-md bg-background-secondary px-2.5 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-foreground-secondary">{metadata}</p>}
        {hasAttributes && <details className="mt-1 text-xs">
          <summary className="cursor-pointer text-foreground-muted">{t('observation.trace-timeline.span-attributes')}</summary>
          {node.parentId && <p className="mb-1 break-all">{t('observation.trace-workspace.parent-span-id')} <code>{node.parentId}</code></p>}
          <pre className="mt-1 max-h-60 overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded-md bg-background-secondary p-2.5 text-xs">
            {JSON.stringify(attributes, null, 2)}
          </pre>
        </details>}
      </section>}
      {node.input && <TracePayload title={t('traceEvent.input')} value={node.input} previewHeight={240} />}
      {node.output && <TracePayload title={t('traceEvent.output')} value={node.output} previewHeight={240} />}
    </div>
  </dialog>;
}

export function FaultExecutionDetail({ projectId, record, backHref, executionHref, report, conversation, historyError, refreshHistory, onSession }: {
  projectId: string;
  record: ObservedExecution;
  backHref: string;
  executionHref: string;
  report?: FaultExecutionReport;
  conversation?: DiagnosisConversation;
  historyError?: unknown;
  refreshHistory(): void;
  onSession(id: string): void;
}) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const [trace, setTrace] = useState<Awaited<ReturnType<typeof evidence.read>>>();
  const [traceError, setTraceError] = useState<unknown>();
  const [traceRefresh, setTraceRefresh] = useState(0);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [closedBranches, setClosedBranches] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<FaultTraceNode>();
  const [focusedNode, setFocusedNode] = useState<string>();
  const [pendingNode, setPendingNode] = useState<string>();
  const [spanIds, setSpanIds] = useState<string[]>([]);
  const composer = useRef<DiagnosisComposerHandle>(null);
  const [showHistory, setShowHistory] = useState(false);
  const historyId = useId();
  const historyTrigger = useRef<HTMLButtonElement>(null);
  const historyClose = useRef<HTMLButtonElement>(null);
  const [conversationSummaries, setConversationSummaries] = useState(new Map<string, { title?: string; count: number }>());
  const [historySummaries, setHistorySummaries] = useState<DiagnosisSessionSummary[]>();
  const [summaryError, setSummaryError] = useState<unknown>();
  const [replying, setReplying] = useState(false);
  const [savedExchange, setSavedExchange] = useState<{ sessionId: string; after: number; exchange: SavedDiagnosisExchange }>();
  const [creating, setCreating] = useState(false);
  const [creationError, setCreationError] = useState<unknown>();
  const createKey = useRef<string>(undefined);
  const createRequest = useRef<AbortController | null>(null);
  const chat = useRef<HTMLDivElement>(null);
  const [chatTail, setChatTail] = useState<HTMLDivElement | null>(null);
  const previousMessageCount = useRef<number>(undefined);
  const executionId = record.executionId;
  const showingReport = Boolean(report);
  const messageCount = conversation?.messages.length;
  const activeSessionId = conversation?.session?.id;
  const activeSessionUpdatedAt = conversation?.session?.updatedAt;
  useEffect(() => {
    const controller = new AbortController();
    setTraceError(undefined);
    evidence.read(projectId, executionId, controller.signal).then(
      value => { if (!controller.signal.aborted) setTrace(value); },
      failure => { if (!controller.signal.aborted) setTraceError(failure); },
    );
    return () => controller.abort();
  }, [projectId, executionId, traceRefresh]);
  useEffect(() => () => createRequest.current?.abort(), []);
  useEffect(() => {
    if (showHistory) historyClose.current?.focus({ preventScroll: true });
  }, [showHistory]);
  useEffect(() => {
    if (!showHistory || !activeSessionId) return;
    const controller = new AbortController();
    setSummaryError(undefined);
    sessions.session(projectId, executionId, controller.signal, {
      sessionId: activeSessionId, includeHistory: true, includeSummaries: true,
    }).then(value => {
      if (!controller.signal.aborted) setHistorySummaries(value.sessions);
    }, error => {
      if (!controller.signal.aborted) setSummaryError(error);
    });
    return () => controller.abort();
  }, [showHistory, projectId, executionId, activeSessionId, activeSessionUpdatedAt]);
  useEffect(() => {
    if (messageCount === undefined) return;
    if (!showingReport || (previousMessageCount.current !== undefined && messageCount > previousMessageCount.current)) {
      chat.current?.scrollTo({ top: chat.current.scrollHeight });
    }
    previousMessageCount.current = messageCount;
  }, [showingReport, messageCount]);
  useEffect(() => {
    if (!conversation?.session) return;
    const id = conversation.session.id;
    const title = conversationTitle(conversation.messages, 60);
    const count = conversation.messages.length;
    setConversationSummaries(previous => {
      const saved = previous.get(id);
      if (saved && saved.title === title && saved.count === count) return previous;
      return new Map(previous).set(id, { title, count });
    });
  }, [conversation]);

  useEffect(() => {
    if (!focusedNode || collapsed) return;
    document.getElementById('diagnosis-node-' + focusedNode)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focusedNode, collapsed, search, closedBranches]);

  const rows = useMemo(() => {
    if (!trace) return [];
    const lower = search.trim().toLocaleLowerCase(localeTag);
    const matching = new Set<string>();
    if (lower) for (const node of trace.nodes) {
      if (!`${node.name} ${node.id} ${node.kind}`.toLocaleLowerCase(localeTag).includes(lower)) continue;
      for (let current: FaultTraceNode | undefined = node; current && !matching.has(current.id);
        current = current.parentId ? trace.byId.get(current.parentId) : undefined) matching.add(current.id);
    }
    const output: FaultTraceTreeRow[] = [];
    const included = (node: FaultTraceNode) => !lower || matching.has(node.id);
    const stack = (nodes: FaultTraceNode[], depth: number, guides: readonly boolean[]) => {
      const siblings = nodes.filter(included);
      return siblings.map((node, index): FaultTraceTreeRow => ({
        node, step: trace.stepById.get(node.id)!, depth, guides, isLast: index === siblings.length - 1,
      })).reverse();
    };
    const visited = new Set<string>();
    const pending = stack(trace.roots, 0, []);
    while (pending.length) {
      const row = pending.pop()!;
      if (visited.has(row.node.id)) continue;
      visited.add(row.node.id);
      output.push(row);
      if (!lower && closedBranches.has(row.node.id)) continue;
      const children = trace.children.get(row.node.id);
      if (!children?.length) continue;
      const childDepth = Math.min(row.depth + 1, maxVisibleDepth);
      const guides = row.depth < maxVisibleDepth ? [...row.guides, !row.isLast] : row.guides;
      for (const child of stack(children, childDepth, guides)) pending.push(child);
    }
    return output;
  }, [trace, search, closedBranches, localeTag]);

  const failures = trace?.nodes.filter(node => node.failed).length ?? 0;
  const hasAnomaly = failures > 0 || Boolean(record.faultType || record.failures?.length || record.toolCallErrorCount) ||
    record.anomaly === 'abnormal' || record.traceStatus === 'failed';
  const formatted = (value: number | undefined) => value === undefined ? '—' : value.toLocaleString(localeTag, { maximumFractionDigits: 2 });
  const displayId = record.taskId ?? record.traceId ?? executionId;
  const messages = conversation?.messages ?? [];
  const committed = savedExchange && messages.some((message, index) =>
    index >= savedExchange.after && message.role === 'user' && message.content === savedExchange.exchange.content &&
    (message.spanIds?.length ?? 0) === savedExchange.exchange.spanIds.length &&
    savedExchange.exchange.spanIds.every((id, offset) => message.spanIds?.[offset] === id) &&
    messages[index + 1]?.role === 'assistant' && messages[index + 1]?.content === savedExchange.exchange.reply);
  const awaitingReadback = savedExchange && !committed && (!activeSessionId || activeSessionId === savedExchange.sessionId)
    ? savedExchange.exchange : undefined;
  const nodeMap = trace?.byId ?? emptyNodes;

  const historyById = new Map(historySummaries?.map(session => [session.id, session]));
  const pastConversations = (conversation?.sessions ?? []).filter(session => session.id !== activeSessionId)
    .map(session => {
      const recent = historyById.get(session.id);
      const cached = conversationSummaries.get(session.id);
      return { ...session, ...recent, title: cached?.title ?? recent?.title, count: cached?.count ?? recent?.messageCount };
    })
    .filter(session => session.count !== 0);
  const traceHref = record.traceId ? `/trace/${encodeURIComponent(record.traceId)}${record.spanId ? `?spanId=${encodeURIComponent(record.spanId)}` : ''}` : undefined;
  const historyFeedback = historyError !== undefined ? <div role="alert" className="space-y-2 break-words text-sm text-error">
    <p>{errorMessage(historyError)}</p>
    {historyError instanceof ApiRequestError && historyError.status === 401
      ? <Link href={'/login?' + new URLSearchParams({ returnTo: report?.href ?? executionHref })} className="text-primary hover:underline">{t('diagnosis.fault-history.connect-to-project')}</Link>
      : <Button variant="outline" size="sm" onClick={refreshHistory}>{t('diagnosis.fault-history.reload')}</Button>}
  </div> : !conversation && <p role="status" className="text-xs text-foreground-muted">{t('diagnosis.fault-history.loading-diagnosis-history')}</p>;
  const creationFeedback = creationError !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(creationError)}</p>;

  function closeHistory() {
    setShowHistory(false);
    historyTrigger.current?.focus({ preventScroll: true });
  }

  function selectHistory(id: string) {
    setSavedExchange(undefined);
    setSpanIds([]);
    if (showHistory) closeHistory();
    onSession(id);
  }

  async function newConversation() {
    if (replying || createRequest.current) return;
    const request = createRequest.current = new AbortController();
    createKey.current ??= safeUUID();
    setCreating(true);
    setCreationError(undefined);
    try {
      const session = await sessions.createSession(projectId, executionId, createKey.current, request.signal);
      if (!request.signal.aborted) {
        createKey.current = undefined;
        selectHistory(session.id);
      }
    } catch (error) {
      if (!request.signal.aborted) setCreationError(error);
    } finally {
      createRequest.current = null;
      if (!request.signal.aborted) setCreating(false);
    }
  }

  function addReference(id: string) {
    setSpanIds(previous => previous.includes(id) || previous.length >= 100 ? previous : [...previous, id]);
    composer.current?.focusForReference();
  }

  const focusNode = useCallback((id: string) => {
    if (!trace?.byId.has(id)) return false;
    setCollapsed(false);
    setSearch('');
    setClosedBranches(previous => {
      const next = new Set(previous);
      const visited = new Set<string>();
      let currentId: string | undefined = id;
      while (currentId && !visited.has(currentId)) {
        visited.add(currentId);
        next.delete(currentId);
        currentId = trace.byId.get(currentId)?.parentId;
      }
      return next;
    });
    setFocusedNode(id);
    return true;
  }, [trace]);

  function locateNode(id: string) {
    if (trace || traceError !== undefined) return focusNode(id);
    setPendingNode(id);
    return true;
  }

  useEffect(() => {
    if (!pendingNode || (!trace && traceError === undefined)) return;
    setPendingNode(undefined);
    if (!focusNode(pendingNode) && record.traceId) {
      router.push(`/trace/${encodeURIComponent(record.traceId)}?spanId=${encodeURIComponent(pendingNode)}`);
    }
  }, [focusNode, pendingNode, record.traceId, router, trace, traceError]);

  function openNode(id: string) {
    if (trace?.byId.has(id)) {
      setCollapsed(false);
      setSelected(trace.byId.get(id));
    }
  }

  return <section className="ai-card flex min-h-[36rem] flex-1 flex-col overflow-hidden">
    <header className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2.5">
      <Button variant="outline" size="sm" asChild><Link href={backHref} scroll={false}><ArrowLeft size={13} />{t('common.back')}</Link></Button>
      <div className="min-w-0 flex-[1_1_240px] border-l border-border pl-3">
        <p className="mb-0.5 text-[9px] font-bold tracking-widest text-foreground-muted">EXECUTION SESSION</p>
        <p className="break-all font-mono text-[13px] font-bold">{displayId}
          {record.agentName && <span className="font-sans text-xs font-semibold text-foreground-muted"> · {record.agentName}</span>}</p>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-y-2">
        <SessionStat label={t('diagnosis.fault-history.chain-status')} value={hasAnomaly ? t('diagnosis.fault-history.execution-anomaly') : t('diagnosis.fault-history.normal')} warning={hasAnomaly} />
        <SessionStat label={t('diagnosis.fault-history.nodes')} value={formatted(trace?.nodes.length ?? record.spanCount)} />
        <SessionStat label="LLM" value={formatted(record.llmCalls)} />
        <SessionStat label={t('diagnosis.fault-history.fault-nodes')} value={trace ? formatted(failures) : '—'} warning={failures > 0} />
        <SessionStat label="Token" value={formatted(record.tokens)} />
        <SessionStat label={t('diagnosis.fault-history.duration')} value={record.latencyMs === undefined ? '—' : `${formatted(record.latencyMs)} ms`} />
      </div>
      {traceHref && <Button variant="outline" size="sm" asChild><Link href={traceHref}><GitBranch size={12} />Trace</Link></Button>}
      {!report && record.traceId && <Button variant="outline" size="sm" asChild>
        <Link href={diagnosisFormHref(record.traceId, executionHref)}>{t('diagnosis.fault-history.start-diagnosis')}</Link>
      </Button>}
    </header>
    <div className={`grid min-h-0 flex-1 overflow-hidden ${collapsed ? 'lg:grid-cols-[44px_minmax(0,1fr)]' : 'lg:grid-cols-[320px_minmax(0,1fr)]'}`}>
      <aside className="flex min-h-0 min-w-0 flex-col border-b border-border bg-card lg:border-r lg:border-b-0">
        {collapsed ? <div className="flex items-center gap-2 border-b border-border p-2 lg:h-full lg:flex-col">
          <Button size="icon" variant="outline" className="size-[30px] shrink-0"
            aria-label={t('diagnosis.fault-history.expand-trace')} onClick={() => setCollapsed(false)}><ChevronRight size={14} /></Button>
          <span className="rounded-md bg-background-secondary px-1 py-0.5 text-center text-[10px] text-foreground-muted lg:mt-auto">
            <b className="block font-mono text-[11px] text-foreground">{trace?.nodes.length ?? 0}</b>{t('diagnosis.fault-history.nodes')}
          </span>
        </div> : <>
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
            <span className="grid size-[26px] shrink-0 place-items-center rounded-md border border-primary-border bg-primary-subtle text-primary">
              <GitBranch size={13} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[9.5px] font-bold tracking-widest text-foreground-muted">EXECUTION TRACE</p>
              <p className="truncate text-xs font-semibold">{t('diagnosis.parity.executionTraceNodes', { count: trace?.nodes.length ?? 0 })}</p>
            </div>
            <Button size="icon" variant="outline" className="size-[26px] shrink-0"
              aria-label={t('diagnosis.fault-history.collapse-trace')} onClick={() => setCollapsed(true)}><PanelLeft size={13} /></Button>
          </div>
          <div className="border-b border-border px-3 py-2">
            <label className="flex h-[30px] items-center gap-1.5 rounded-md border border-border bg-background-secondary px-2">
              <Search size={13} className="text-foreground-muted" aria-hidden="true" />
              <input className="w-full border-0! bg-transparent! px-0! py-0! text-xs shadow-none! outline-none"
                aria-label={t('diagnosis.fault-history.search-nodes')} placeholder={t('diagnosis.fault-history.search-nodes')}
                value={search} onChange={event => setSearch(event.target.value)} />
            </label>
          </div>
        </>}
        {!collapsed && <>
          <div className="max-h-[330px] min-h-0 flex-1 overflow-auto px-1 pt-1 pb-6 lg:max-h-[calc(100vh-17rem)]">
            {traceError !== undefined ? <div className="space-y-2 p-3 text-xs">
              <p role="alert" className="break-words text-error">{errorMessage(traceError)}</p>
              <Button variant="outline" size="sm" onClick={() => setTraceRefresh(value => value + 1)}>{t('diagnosis.fault-history.reload')}</Button>
            </div> : !trace ? <p role="status" className="p-3 text-xs text-foreground-muted">{t('observation.trace-workspace.loading-trace')}</p>
              : rows.length === 0 ? <p className="p-3 text-xs text-foreground-muted">{t('observation.trace-timeline.no-matching-steps')}</p>
                : <ul>{rows.map(row => {
                  const { node } = row;
                  const searching = Boolean(search.trim());
                  return <FaultTraceRow key={node.id} row={row} hasChildren={Boolean(trace.children.get(node.id)?.length)}
                    expanded={!closedBranches.has(node.id) || searching} searching={searching} highlighted={focusedNode === node.id}
                    referenceDisabled={spanIds.includes(node.id) || spanIds.length >= 100}
                    onToggle={() => setClosedBranches(current => {
                      const next = new Set(current);
                      if (next.has(node.id)) next.delete(node.id);
                      else next.add(node.id);
                      return next;
                    })}
                    onOpen={() => openNode(node.id)} onQuote={() => addReference(node.id)} />;
                })}</ul>}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-y border-border bg-background-secondary px-3 py-2 text-[10.5px] text-foreground-muted">
            <Clock size={12} aria-hidden="true" />{new Date(record.timestamp).toLocaleString(localeTag)}
            {failures > 0 && <b className="text-warning">{t('diagnosis.fault-history.node-failure-count', { count: failures })}</b>}
          </div>
          <details className="px-3 py-2 text-[11px]">
            <summary className="cursor-pointer font-semibold text-foreground-muted">{t('diagnosis.fault-history.trace-details')}</summary>
            {record.input && <p className="mt-2 whitespace-pre-wrap break-words">{record.input}</p>}
            {record.output && <details className="mt-2"><summary className="cursor-pointer">{t('diagnosis.fault-history.execution-results')}</summary>
              <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{record.output}</p></details>}
            {record.failures?.map((failure, index) => <p key={index} className="text-error">{failure.type} · {failure.description}</p>)}
          </details>
        </>}
      </aside>
      <div className="relative flex min-h-0 min-w-0 flex-col bg-background-secondary">
        <header className="flex flex-wrap items-center gap-3 border-b border-border bg-card px-4 py-3 sm:px-5">
          <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground"><Sparkles size={16} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-bold">{t('diagnosis.fault-history.smart-diagnosis')}</h2>
            <div className="mt-0.5 text-[10.5px] tracking-wider text-foreground-muted">FAULT-DIAGNOSIS-AGENT</div>
          </div>
          {(record.faultType || failures > 0 || record.failures?.length || Boolean(record.toolCallErrorCount)) &&
            <span className="rounded-full border border-primary-border bg-primary-subtle px-2 py-1 text-[11px] text-primary">{t('diagnosis.fault-history.trace-errors-loaded')}</span>}
          <span className="rounded-full border border-border bg-background-secondary px-2 py-1 text-[11px] text-foreground-secondary">
            {t('diagnosis.fault-history.skill-count', { count: record.skills?.length ?? 0 })}
          </span>
          <span aria-hidden className="h-4 w-px bg-border" />
          <AgentDebugCapabilitySheet />
          <Button size="sm" variant="outline" disabled={!conversation || creating || replying} onClick={() => void newConversation()}>
            <Plus size={13} />{t('diagnosis.fault-history.new-conversation')}
          </Button>
          <Button ref={historyTrigger} size="sm" variant="outline" aria-expanded={showHistory} aria-controls={showHistory ? historyId : undefined}
            className={showHistory ? 'border-primary-border bg-primary-subtle text-primary' : undefined}
            title={t('diagnosis.fault-history.conversation-history')}
            onClick={showHistory ? closeHistory : () => setShowHistory(true)}>
            <History size={13} />{t('diagnosis.fault-history.history')}
            {pastConversations.length > 0 && <span className="rounded-full bg-primary px-1 text-[9px] text-primary-foreground">{pastConversations.length}</span>}
          </Button>
        </header>
        {showHistory && <aside id={historyId} aria-labelledby={historyId + '-title'}
          onKeyDown={event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            closeHistory();
          }}
          className="absolute inset-y-0 right-0 z-10 flex w-80 max-w-full flex-col border-l border-border bg-card shadow-lg">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
            <h3 id={historyId + '-title'} className="flex items-center gap-2 text-sm font-semibold"><History size={14} className="text-primary" />{t('diagnosis.fault-history.conversation-history')}</h3>
            <Button ref={historyClose} variant="ghost" size="icon" onClick={closeHistory} aria-label={t('common.close')}><X size={14} /></Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto py-2">
            {historyFeedback ? <div className="px-3.5 py-6">{historyFeedback}</div> : <>
              {messages.length > 0 && <div>
                <h4 className="px-3.5 pt-1 pb-0.5 text-[10px] font-bold tracking-widest text-foreground-muted uppercase">{t('diagnosis.fault-history.current-conversation')}</h4>
                <button type="button" aria-current="true" onClick={closeHistory}
                  className="w-full border-b border-border bg-primary-subtle px-3.5 py-2 text-left text-xs text-primary">
                  <span className="block truncate font-semibold">{conversationTitle(messages, 50) || t('diagnosis.fault-history.history-current-title')}</span>
                  <span className="mt-1 block text-[10px] text-foreground-muted">{t('diagnosis.fault-history.message-count', { count: messages.length })}</span>
                </button>
              </div>}
              {summaryError !== undefined && <p role="status" className="px-3.5 py-2 text-xs text-foreground-muted">{errorMessage(summaryError)}</p>}
              {pastConversations.length > 0 && <div>
                <h4 className="px-3.5 pt-2 pb-0.5 text-[10px] font-bold tracking-widest text-foreground-muted uppercase">{t('diagnosis.fault-history.past-conversations')}</h4>
                {pastConversations.map(session => {
                  const title = session.title || (session.count ? t('diagnosis.fault-history.history-past-title') : undefined);
                  const date = <time dateTime={session.updatedAt}>{new Date(session.updatedAt).toLocaleString(localeTag)}</time>;
                  return <button key={session.id} type="button" disabled={replying || creating} onClick={() => selectHistory(session.id)}
                    className="block w-full border-b border-border px-3.5 py-2 text-left text-xs hover:bg-background-secondary disabled:opacity-50">
                    <span className="block truncate font-medium">{title ?? date}</span>
                    {session.count !== undefined && <span className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-foreground-muted">
                      {title && date}<span>{t('diagnosis.fault-history.history-past-message-count', { count: session.count })}</span>
                    </span>}
                  </button>;
                })}
              </div>}
              {messages.length === 0 && pastConversations.length === 0 &&
                <p className="p-4 text-center text-xs text-foreground-muted">{t('diagnosis.fault-history.no-saved-diagnosis-conversations')}</p>}
            </>}
          </div>
          <footer className="shrink-0 space-y-2 border-t border-border px-3.5 py-2.5">
            {creationFeedback}
            <Button size="sm" variant="outline" className="w-full" disabled={!conversation || historyError !== undefined || creating || replying} onClick={() => void newConversation()}>
              <Plus size={13} />{t('diagnosis.fault-history.add-conversation')}
            </Button>
          </footer>
        </aside>}
        <div ref={chat} className="max-h-[calc(100vh-20rem)] min-h-28 flex-1 space-y-4 overflow-auto px-4 pt-5 pb-3 sm:px-6">
          {report ? report.render((traceId, spanId) => traceId === record.traceId && locateNode(spanId))
            : <AgentDebugPanel projectId={projectId} executionId={executionId} traceId={record.traceId} reportReturnTo={executionHref} locateSpan={locateNode} />}
          {!showHistory && <>{creationFeedback}{historyFeedback}</>}
          {messages.map(message => <DiagnosisChatMessage key={message.id} {...message} nodes={nodeMap} locate={focusNode} />)}
          {awaitingReadback && <>
            <DiagnosisChatMessage role="user" {...awaitingReadback} nodes={nodeMap} locate={focusNode} />
            <DiagnosisChatMessage role="assistant" content={awaitingReadback.reply} createdAt={awaitingReadback.createdAt}
              nodes={nodeMap} locate={focusNode} />
          </>}
          <div ref={setChatTail} className="space-y-4 empty:hidden" />
        </div>
        {conversation && historyError === undefined && <DiagnosisConversationForm key={conversation.session?.id ?? 'default'} ref={composer}
          projectId={projectId} executionId={executionId} sessionId={conversation.session?.id}
          nodes={trace?.nodes ?? []} nodeMap={nodeMap} executionStartedAt={record.timestamp} spanIds={spanIds}
          onSpanIdsChange={setSpanIds} locateNode={focusNode} chatTail={chatTail}
          showSuggestions={!messages.length && !awaitingReadback} locked={creating || !!awaitingReadback} onBusyChange={setReplying}
          onSaved={(id, exchange) => {
            setSavedExchange({ sessionId: id, after: activeSessionId === id ? messages.length : 0, exchange });
            onSession(id);
          }} />}
      </div>
    </div>
    {selected && <FaultNodeDialog key={selected.id} node={selected} executionStartedAt={record.timestamp} close={() => setSelected(undefined)}
      quote={() => addReference(selected.id)} />}
  </section>;
}
