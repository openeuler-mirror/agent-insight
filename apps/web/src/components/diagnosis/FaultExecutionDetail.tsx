'use client';

import Link from 'next/link';
import { ArrowLeft, AtSign, Bot, ChevronDown, ChevronRight, Clock, GitBranch, History, PanelLeft, Plus, Search, Sparkles, UserRound, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ExecutionEvidence } from '@/components/observation/ExecutionEvidence';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import { createFaultTraceClient, type FaultTraceNode } from '@/lib/api/fault-trace';
import { createFaultHistoryClient, type DiagnosisConversation, type ObservedExecution } from '@/lib/api/fault-history';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { DiagnosisConversationForm } from './DiagnosisConversationForm';
import { DiagnosisChatMarkdown } from './DiagnosisChatMarkdown';
import { AgentDebugPanel } from './AgentDebugPanel';
import { formatDurationMs } from '@/lib/trace-duration';
import { diagnosisFormHref } from '@/lib/diagnosis-navigation';
import { TracePayload } from '@/components/observation/TracePayload';

const evidence = createFaultTraceClient();
const sessions = createFaultHistoryClient();
const emptyNodes = new Map<string, FaultTraceNode>();
const badgeClass = { llm: 'ai-badge-b', tool: 'ai-badge-b', skill: 'ai-badge-g', agent: 'ai-badge-b', task: 'ai-badge-gr',
  flow: 'ai-badge-y', system: 'ai-badge-gr', span: 'ai-badge-gr', message: 'ai-badge-gr' };

function NodeTag({ kind }: { kind: FaultTraceNode['kind'] }) {
  return <span className={`ai-badge ${badgeClass[kind]} shrink-0 font-mono text-[9px]`}>{kind.toUpperCase()}</span>;
}

function SessionStat({ label, value, warning }: { label: string; value: string; warning?: boolean }) {
  return <div className="shrink-0 border-l border-border px-3.5 text-center">
    <div className="mb-[3px] text-[9.5px] font-bold tracking-widest text-foreground-muted uppercase">{label}</div>
    <div className={`font-mono text-[15px] leading-none font-bold ${warning ? 'text-warning' : 'text-foreground'}`}>{value}</div>
  </div>;
}

function FaultNodeDialog({ node, close, quote }: { node: FaultTraceNode; close(): void; quote(): void }) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const stats = [
    [t('diagnosis.fault-history.duration'), node.durationMs === undefined ? undefined : formatDurationMs(node.durationMs, localeTag)],
    ['Tokens', node.usage?.total?.toLocaleString(localeTag)],
    ['IN', node.usage?.input?.toLocaleString(localeTag)],
    ['OUT', node.usage?.output?.toLocaleString(localeTag)],
  ].filter(([, value]) => value !== undefined);
  return <dialog ref={dialog} onClose={close} aria-labelledby="diagnosis-node-title"
    className="m-auto max-h-[calc(100dvh-80px)] w-[min(540px,calc(100%_-_40px))] overflow-auto rounded-[14px] border border-border bg-card px-[22px] py-5 text-foreground shadow-2xl backdrop:bg-black/35 backdrop:backdrop-blur-[2px]">
    <div className="mb-3.5 flex items-start gap-2.5">
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <NodeTag kind={node.kind} />
          {node.failed || node.durationMs !== undefined ? <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${node.failed ? 'bg-error-subtle text-error' : 'bg-success-subtle text-success'}`}>
            <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
            {t(node.failed ? 'diagnosis.parity.nodeError' : 'diagnosis.parity.nodeSuccess')}
          </span> : null}
        </div>
        <h2 id="diagnosis-node-title" className="break-words text-[15px] font-bold leading-tight">{node.name}</h2>
        <p className="mt-0.5 break-all font-mono text-[11px] text-foreground-muted">{node.id}</p>
      </div>
      <Button variant="outline" size="sm" onClick={quote}><AtSign size={13} />{t('diagnosis.diagnosis-conversation-form.reference-span')}</Button>
      <Button variant="outline" size="icon" className="size-7 shrink-0 bg-background-secondary"
        onClick={() => dialog.current?.close()} aria-label={t('common.close')}><X size={14} /></Button>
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
      {node.input !== undefined && <TracePayload title={t('traceEvent.input')} value={node.input} />}
      {node.output !== undefined && <TracePayload title={t('traceEvent.output')} value={node.output} />}
      <details className="text-xs">
        <summary className="cursor-pointer text-foreground-muted">{t('observation.trace-timeline.span-attributes')}</summary>
        {node.parentId && <p className="mb-1 break-all">{t('observation.trace-workspace.parent-span-id')} <code>{node.parentId}</code></p>}
        <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background-secondary p-2.5 text-xs">
          {JSON.stringify(node.attributes, null, 2)}
        </pre>
      </details>
    </div>
  </dialog>;
}

export function FaultExecutionDetail({ projectId, record, backHref, executionHref, conversation, historyError, refreshHistory, onSession }: {
  projectId: string;
  record: ObservedExecution;
  backHref: string;
  executionHref: string;
  conversation?: DiagnosisConversation;
  historyError?: unknown;
  refreshHistory(): void;
  onSession(id: string): void;
}) {
  const { t, localeTag } = useI18n();
  const [trace, setTrace] = useState<Awaited<ReturnType<typeof evidence.read>>>();
  const [traceError, setTraceError] = useState<unknown>();
  const [traceRefresh, setTraceRefresh] = useState(0);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [closedBranches, setClosedBranches] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<FaultTraceNode>();
  const [focusedNode, setFocusedNode] = useState<string>();
  const [spanIds, setSpanIds] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showAgentDebug, setShowAgentDebug] = useState(false);
  const debugPanel = useId();
  const [replying, setReplying] = useState(false);
  const [creating, setCreating] = useState(false);
  const [creationError, setCreationError] = useState<unknown>();
  const createKey = useRef<string>(undefined);
  const createRequest = useRef<AbortController | null>(null);
  const chat = useRef<HTMLDivElement>(null);
  const executionId = record.executionId;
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
    chat.current?.scrollTo({ top: chat.current.scrollHeight });
  }, [conversation?.messages.length]);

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
    const output: { node: FaultTraceNode; depth: number }[] = [];
    const visited = new Set<string>();
    const pending = trace.roots.map(node => ({ node, depth: 0 })).reverse();
    while (pending.length) {
      const row = pending.pop()!;
      if (visited.has(row.node.id)) continue;
      visited.add(row.node.id);
      if (lower && !matching.has(row.node.id)) continue;
      output.push(row);
      if (!lower && closedBranches.has(row.node.id)) continue;
      const children = trace.children.get(row.node.id) ?? [];
      for (let i = children.length - 1; i >= 0; i--) pending.push({ node: children[i], depth: row.depth + 1 });
    }
    return output;
  }, [trace, search, closedBranches, localeTag]);

  const failures = trace?.nodes.filter(node => node.failed).length ?? 0;
  const hasAnomaly = failures > 0 || Boolean(record.faultType || record.failures?.length || record.toolCallErrorCount) ||
    record.anomaly === 'abnormal' || record.traceStatus === 'failed';
  const formatted = (value: number | undefined) => value === undefined ? '—' : value.toLocaleString(localeTag, { maximumFractionDigits: 2 });
  const displayId = record.taskId ?? record.traceId ?? executionId;
  const messages = conversation?.messages ?? [];
  const traceHref = record.traceId ? `/trace/${encodeURIComponent(record.traceId)}${record.spanId ? `?spanId=${encodeURIComponent(record.spanId)}` : ''}` : undefined;

  function selectHistory(id: string) {
    setSpanIds([]);
    setShowHistory(false);
    onSession(id);
  }

  async function newConversation() {
    if (replying || createRequest.current) return;
    const request = createRequest.current = new AbortController();
    createKey.current ??= crypto.randomUUID();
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
  }

  function focusNode(id: string) {
    if (!trace?.byId.has(id)) return;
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
  }

  function openNode(id: string) {
    if (trace?.byId.has(id)) {
      setCollapsed(false);
      setSelected(trace.byId.get(id));
    }
  }

  return <section className="ai-card flex min-h-[36rem] flex-1 flex-col overflow-hidden">
    <header className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2.5">
      <Button variant="outline" size="sm" asChild><Link href={backHref} scroll={false}><ArrowLeft size={13} />{t('common.back')}</Link></Button>
      <p className="min-w-0 break-all font-mono text-[13px] font-bold">{displayId}
        {record.agentName && <span className="font-sans text-xs font-semibold text-foreground-muted"> · {record.agentName}</span>}</p>
      <div className="ml-auto flex flex-wrap items-center gap-y-2">
        <SessionStat label={t('diagnosis.fault-history.chain-status')} value={hasAnomaly ? t('diagnosis.fault-history.execution-anomaly') : t('diagnosis.fault-history.normal')} warning={hasAnomaly} />
        <SessionStat label={t('diagnosis.fault-history.nodes')} value={formatted(trace?.nodes.length ?? record.spanCount)} />
        <SessionStat label="LLM" value={formatted(record.llmCalls)} />
        <SessionStat label={t('diagnosis.fault-history.fault-nodes')} value={trace ? formatted(failures) : '—'} warning={failures > 0} />
        <SessionStat label="Token" value={formatted(record.tokens)} />
        <SessionStat label={t('diagnosis.fault-history.duration')} value={record.latencyMs === undefined ? '—' : `${formatted(record.latencyMs)} ms`} />
      </div>
      {traceHref && <Button variant="outline" size="sm" asChild><Link href={traceHref}><GitBranch size={12} />Trace</Link></Button>}
      {record.traceId && <Button variant="outline" size="sm" asChild>
        <Link href={diagnosisFormHref(record.traceId, executionHref)}>{t('diagnosis.fault-history.start-diagnosis')}</Link>
      </Button>}
      <Button type="button" variant="outline" size="sm" aria-expanded={showAgentDebug} aria-controls={debugPanel}
        onClick={() => setShowAgentDebug(value => !value)}>{t('diagnosis.fault-history.agent-debugging')}</Button>
    </header>
    <section id={debugPanel} hidden={!showAgentDebug} aria-label={t('diagnosis.fault-history.agent-debugging')}
      className="max-h-[52dvh] overflow-auto border-b border-border bg-card p-3">
      {showAgentDebug && <AgentDebugPanel projectId={projectId} executionId={executionId} traceId={record.traceId} />}
    </section>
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
                : <ul>{rows.map(({ node, depth }) => {
                  const hasChildren = Boolean(trace.children.get(node.id)?.length);
                  return <li id={'diagnosis-node-' + node.id} className={`flex min-w-0 items-center gap-1 rounded-md py-0.5 hover:bg-background-secondary ${focusedNode === node.id ? 'bg-primary-subtle' : ''}`}
                    style={{ paddingInlineStart: 4 + Math.min(depth, 8) * 14 }} key={node.id}>
                    {hasChildren ? <button type="button" disabled={Boolean(search.trim())} aria-expanded={!closedBranches.has(node.id) || Boolean(search.trim())}
                      className="grid size-4 shrink-0 place-items-center text-foreground-muted" aria-label={node.name}
                      onClick={() => setClosedBranches(current => {
                        const next = new Set(current);
                        if (next.has(node.id)) next.delete(node.id);
                        else next.add(node.id);
                        return next;
                      })}>{closedBranches.has(node.id) && !search.trim() ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</button>
                      : <span className="size-4 shrink-0" />}
                    <button type="button" title={node.name} onClick={() => openNode(node.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px]">
                      <NodeTag kind={node.kind} />
                      <span className={`flex-1 truncate ${node.failed ? 'text-error' : ''}`}>{node.name}</span>
                      {node.durationMs !== undefined && <span className="shrink-0 font-mono text-[10px] text-foreground-muted">{formatted(node.durationMs)} ms</span>}
                    </button>
                    <button type="button" aria-label={t('diagnosis.diagnosis-conversation-form.reference-span') + ` ${node.name}`}
                      className="grid size-5 shrink-0 place-items-center text-foreground-muted hover:text-primary disabled:opacity-40"
                      disabled={spanIds.includes(node.id) || spanIds.length >= 100} onClick={() => addReference(node.id)}><AtSign size={12} /></button>
                  </li>;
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
          <Button size="sm" variant="outline" disabled={!conversation || creating || replying} onClick={() => void newConversation()}>
            <Plus size={13} />{t('diagnosis.fault-history.new-conversation')}
          </Button>
          <Button size="sm" variant={showHistory ? 'secondary' : 'outline'} aria-expanded={showHistory}
            onClick={() => setShowHistory(value => !value)}><History size={13} />{t('diagnosis.fault-history.history')}</Button>
        </header>
        {showHistory && <aside className="absolute inset-y-0 right-0 z-10 w-80 max-w-full overflow-auto border-l border-border bg-card shadow-lg">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold"><History size={14} />{t('diagnosis.fault-history.conversation-history')}</h3>
            <Button variant="ghost" size="icon" onClick={() => setShowHistory(false)} aria-label={t('common.close')}><X size={14} /></Button>
          </div>
          {conversation?.session ? <button type="button" onClick={() => setShowHistory(false)}
            className="w-full bg-primary-subtle px-4 py-2 text-left text-xs text-primary">
            <span className="block truncate font-semibold">{messages.find(message => message.role === 'user')?.content ?? t('diagnosis.fault-history.current-conversation')}</span>
            <span className="mt-1 block text-foreground-muted">{t('diagnosis.fault-history.message-count', { count: messages.length })}</span>
          </button> : <p className="p-4 text-center text-xs text-foreground-muted">{t('diagnosis.fault-history.no-saved-diagnosis-conversations')}</p>}
          {(conversation?.sessions ?? []).some(session => session.id !== conversation?.session?.id) && <div>
            <h4 className="bg-background-secondary px-4 py-2 text-[10.5px] font-semibold tracking-wide text-foreground-muted uppercase">{t('diagnosis.fault-history.past-conversations')}</h4>
            {conversation?.sessions?.filter(session => session.id !== conversation.session?.id).map(session => <button key={session.id}
              type="button" disabled={replying || creating} onClick={() => selectHistory(session.id)}
              className="block w-full border-b border-border px-4 py-2 text-left text-xs hover:bg-background-secondary disabled:opacity-50">
              <time dateTime={session.createdAt}>{new Date(session.createdAt).toLocaleString(localeTag)}</time>
            </button>)}
          </div>}
        </aside>}
        <div ref={chat} className="max-h-[calc(100vh-20rem)] min-h-28 flex-1 space-y-4 overflow-auto px-4 pt-5 pb-3 sm:px-6">
          <ExecutionEvidence projectId={projectId} executionId={executionId} traceId={record.traceId} />
          {creationError !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(creationError)}</p>}
          {historyError !== undefined ? <div role="alert" className="space-y-2 text-sm text-error">
            <p>{errorMessage(historyError)}</p>
            {historyError instanceof ApiRequestError && historyError.status === 401
              ? <Link href={'/login?' + new URLSearchParams({ returnTo: executionHref })} className="text-primary hover:underline">{t('diagnosis.fault-history.connect-to-project')}</Link>
              : <Button variant="outline" size="sm" onClick={refreshHistory}>{t('diagnosis.fault-history.reload')}</Button>}
          </div> : !conversation && <p role="status" className="text-xs text-foreground-muted">{t('diagnosis.fault-history.loading-diagnosis-history')}</p>}
          {messages.map(message => {
            const user = message.role === 'user';
            return <article key={message.id} className={`flex items-start gap-2 ${user ? 'flex-row-reverse' : ''}`}>
              <span aria-hidden="true" className={`mt-[18px] grid size-[26px] shrink-0 place-items-center rounded-lg ${user
                ? 'bg-foreground text-background' : 'bg-primary text-primary-foreground'}`}>{user ? <UserRound size={14} /> : <Bot size={14} />}</span>
              <div className="min-w-0 max-w-[86%]">
                <p className={`mb-1 text-[10.5px] text-foreground-muted ${user ? 'text-right' : ''}`}>
                  {t(user ? 'diagnosis.fault-history.user' : 'diagnosis.fault-history.diagnosis-agent')} · {new Date(message.createdAt).toLocaleString(localeTag)}
                </p>
                <div className={`rounded-lg border border-border px-3 py-2 text-sm break-words ${user ? 'bg-primary-subtle' : 'bg-card'}`}>
                  {message.spanIds?.map(id => <button key={id} type="button" disabled={!trace?.byId.has(id)} onClick={() => focusNode(id)}
                    className="mr-1 inline-flex max-w-full items-center gap-1 rounded-md border border-primary-border px-1.5 text-xs text-primary">
                    <AtSign size={11} /><span className="truncate">{trace?.byId.get(id)?.name ?? id}</span>
                  </button>)}
                  <DiagnosisChatMarkdown content={message.content} nodes={trace?.byId ?? emptyNodes} select={focusNode} />
                </div>
              </div>
            </article>;
          })}
        </div>
        {conversation && historyError === undefined && <DiagnosisConversationForm key={conversation.session?.id ?? 'default'}
          projectId={projectId} executionId={executionId} sessionId={conversation.session?.id}
          nodes={trace?.nodes ?? []} spanIds={spanIds} onSpanIdsChange={setSpanIds} openNode={openNode}
          showSuggestions={!messages.length} locked={creating} onBusyChange={setReplying} onSaved={onSession} />}
      </div>
    </div>
    {selected && <FaultNodeDialog node={selected} close={() => setSelected(undefined)}
      quote={() => { addReference(selected.id); setSelected(undefined); }} />}
  </section>;
}
