'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createCollaborationsClient, type CollaborationEvent, type CollaborationPage, type CollaborationSummary } from '@/lib/api/modules/observation/collaborations';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createExecutionEvidence } from '@/lib/api/modules/observation/execution-evidence';
import { collaborationEvidenceBody, type CollaborationEvidenceLocation } from '@/lib/modules/observation/collaboration-evidence';
import { CollaborationGraph } from './CollaborationGraph';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createCollaborationsClient();
const evidence = createExecutionEvidence();
const listHref = '/observe/collaborations';
const traceHref = (traceId: string, spanId?: string) =>
  '/trace/' + encodeURIComponent(traceId) + (spanId ? '?' + new URLSearchParams({ spanId }) : '');

const anchorLabels = (translate: Translate): Record<string, string> => ({
  confirmed: translate('observation.collaboration-explorer.confirmed-link'), candidate: translate('observation.collaboration-explorer.candidate-location'), time_ordered: translate('observation.collaboration-explorer.inferred-by-time'), ambiguous: translate('observation.collaboration-explorer.ambiguous'),
  waiting_trace: translate('observation.collaboration-explorer.waiting-for-trace'), not_found: translate('observation.collaboration-explorer.step-not-found'), not_provided: translate('observation.collaboration-explorer.step-not-linked'), pending: translate('observation.collaboration-explorer.pending-lookup'),
});

function mergeItems<T>(previous: readonly T[], next: readonly T[], key: (item: T) => string): T[] {
  return [...new Map([...previous, ...next].map(item => [key(item), item])).values()];
}

function sourceLabel(translate: Translate, source: string) {
  if (source === 'reported') return translate('observation.collaboration-explorer.user-reported');
  if (source === 'trace') return translate('observation.collaboration-explorer.direct-evidence-from-the-original-trace');
  return source === 'goal-plus-semantic' ? translate('observation.collaboration-explorer.automatically-collected-by-goal-plus') : source;
}

type Selection = { kind: 'node' | 'event'; id: string };

export function CollaborationExplorer({ projectId, collaborationId, nativeTraceId }: {
  projectId: string;
  collaborationId?: string;
  nativeTraceId?: string;
}) {
  const { t: translate } = useI18n();
  const [entries, setEntries] = useState<CollaborationSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [graph, setGraph] = useState<CollaborationPage>();
  const [filter, setFilter] = useState('');
  const [selection, setSelection] = useState<Selection>();
  const [evidenceRevision, clearOriginal] = useReducer((value: number) => value + 1, 0);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(true);
  const request = useRef<AbortController | null>(null);
  const isDetail = collaborationId !== undefined || nativeTraceId !== undefined;
  const returnTo = collaborationId ? `${listHref}/${encodeURIComponent(collaborationId)}`
    : nativeTraceId ? `${listHref}?${new URLSearchParams({ traceId: nativeTraceId })}` : listHref;

  const load = useCallback(async (more?: string | number) => {
    request.current?.abort();
    const active = new AbortController();
    request.current = active;
    setBusy(true);
    setError(undefined);
    try {
      if (nativeTraceId !== undefined || collaborationId !== undefined) {
        clearOriginal();
        const offset = typeof more === 'number' ? more : 0;
        const next = nativeTraceId
          ? await api.native(projectId, nativeTraceId, offset, active.signal)
          : await api.detail(projectId, collaborationId!, offset, active.signal);
        if (active.signal.aborted) return;
        setGraph(previous => previous && more !== undefined ? {
          ...next,
          nodes: mergeItems(previous.nodes, next.nodes, node => node.sessionId),
          events: mergeItems(previous.events, next.events, event => event.eventId),
          automaticEvents: mergeItems(previous.automaticEvents, next.automaticEvents, event => event.eventId),
          resolutionComplete: previous.resolutionComplete && next.resolutionComplete,
        } : next);
        if (more === undefined) setSelection(undefined);
      } else {
        const next = await api.list(projectId, typeof more === 'string' ? more : undefined, active.signal);
        if (active.signal.aborted) return;
        setEntries(previous => more === undefined ? next.items : mergeItems(previous, next.items, entry => entry.collaborationId));
        setNextCursor(next.nextCursor);
      }
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      if (!active.signal.aborted) setBusy(false);
    }
  }, [projectId, collaborationId, nativeTraceId]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  const events = useMemo(() => graph ? mergeItems(graph.automaticEvents, graph.events, event => event.eventId) : [], [graph]);
  const nodes = useMemo(() => new Map(graph?.nodes.map(node => [node.sessionId, node])), [graph]);
  const selectedEvent = selection?.kind === 'event' ? events.find(event => event.eventId === selection.id) : undefined;
  const selectedNode = selection?.kind === 'node' ? nodes.get(selection.id) : undefined;
  const sourceNode = selectedEvent ? nodes.get(selectedEvent.fromSessionId) : selectedNode;
  const sourceTraceId = sourceNode?.traceId;
  const anchor = selectedEvent?.fromAnchor;
  const location: CollaborationEvidenceLocation = anchor?.spanId ? { kind: 'span', spanId: anchor.spanId }
    : anchor?.position ? { kind: 'interaction', index: anchor.position.interactionIndex }
    : { kind: 'execution', rootSpanId: sourceNode?.spanId };

  function select(next: Selection) {
    clearOriginal();
    setSelection(next);
  }
  const relatedNodes = selectedEvent
    ? [...new Set([selectedEvent.fromSessionId, selectedEvent.toSessionId])].flatMap(id => nodes.get(id) ?? [])
    : selectedNode ? [selectedNode] : [];
  const term = filter.trim().toLowerCase();
  const visibleEntries = entries.filter(entry =>
    [entry.collaborationId, entry.sourceRef ?? '', sourceLabel(translate, entry.sourceType)].some(value => value.toLowerCase().includes(term)));

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageContainer>
        <div className="space-y-4">
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold">{translate('observation.collaboration-explorer.agent-collaboration-graph')}</h1>
              <p className="text-sm text-foreground-muted">{translate('observation.collaboration-explorer.layout-note')}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline"><Link href={nativeTraceId ? traceHref(nativeTraceId) : '/trace'}>
                {nativeTraceId ? translate('observation.collaboration-explorer.view-original-trace') : translate('nav.trace')}
              </Link></Button>
              {isDetail && <Button asChild variant="outline"><Link href={listHref}>{translate('observation.collaboration-explorer.all-collaborations')}</Link></Button>}
              <Button disabled={busy} onClick={() => void load()}>{busy ? translate('common.loading') : translate('observation.collaboration-explorer.refresh')}</Button>
            </div>
          </header>
          {isDetail && <p className="text-sm text-foreground-muted">{translate(nativeTraceId
            ? 'observation.collaboration-explorer.native-graph-description'
            : 'observation.collaboration-explorer.reported-graph-description')}</p>}
            {busy && <p role="status" className="text-sm text-foreground-muted">{translate('observation.collaboration-explorer.reading-collaboration-data')}</p>}
            {error !== undefined && <div role="alert" className="space-y-1 break-words text-sm text-error">
              {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('observation.collaboration-explorer.the-collaboration-api-is-unavailable')}</p>}
              <p>{errorMessage(error)}</p>
              {error instanceof ApiRequestError && error.status === 401 && <Link className="text-primary hover:underline" href={'/login?' + new URLSearchParams({ returnTo })}>{translate('observation.collaboration-explorer.connect-to-project')}</Link>}
            </div>}
            {!isDetail && <>
              {entries.length > 0 && <label className="block max-w-sm space-y-2 text-sm">
                <span>{translate('observation.collaboration-explorer.filter-loaded-collaborations')}</span>
                <Input value={filter} onChange={event => setFilter(event.target.value)} placeholder={translate('observation.collaboration-explorer.collaboration-id-or-source')} />
              </label>}
              <section className="divide-y divide-[var(--card-border)] rounded-md border border-[var(--card-border)] bg-card">
                {visibleEntries.length > 0 && <ul className="divide-y divide-[var(--card-border)]">
                {visibleEntries.map(entry => <li key={entry.collaborationId}>
                  <Link className="block p-4 hover:bg-background-secondary" href={`${listHref}/${encodeURIComponent(entry.collaborationId)}`}>
                    <p className="break-all font-medium">{entry.collaborationId}</p>
                    <p className="text-sm text-foreground-muted">{entry.eventCount}{" "}{translate('observation.collaboration-explorer.events')}{" "}{sourceLabel(translate, entry.sourceType)}</p>
                  </Link>
                </li>)}
              </ul>}
              {!busy && error === undefined && !visibleEntries.length &&
                <p className="p-6 text-sm text-foreground-muted">{term ? translate('observation.collaboration-explorer.there-are-no-matches-in-loaded-records') : translate('observation.collaboration-explorer.empty-list-hint')}</p>}
                {nextCursor && <div className="p-4"><Button variant="outline" disabled={busy} onClick={() => void load(nextCursor)}>
                  {translate('observation.collaboration-explorer.load-more')}</Button></div>}
              </section>
            </>}
            {graph && <>
              <p className="flex flex-wrap gap-x-4 gap-y-2 break-all text-sm"><span>{nativeTraceId ?? graph.collaborationId}</span>
                <span>{graph.nodes.length} {translate('observation.collaboration-explorer.sessions')} {events.length} {translate('observation.collaboration-explorer.visible-relationships')}</span>
                <span className="text-foreground-muted">{translate('observation.collaboration-explorer.unknown-outcome')}</span></p>
              {!graph.resolutionComplete && <p role="status" className="text-sm text-warning">{translate('observation.collaboration-explorer.some-traces-or-steps-are-not-linked-yet')}</p>}
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
                <CollaborationGraph nodes={graph.nodes} events={events} selection={selection} onSelect={select} />
                <aside className="max-h-[640px] min-w-0 space-y-3 overflow-auto rounded-md border border-[var(--card-border)] bg-card p-4">
                  {selection && <h2 className="font-medium">{translate('observation.collaboration-explorer.related-evidence')}</h2>}
                  {!selection && <p className="text-sm text-foreground-muted">{translate('observation.collaboration-explorer.select-the-node-or-relationship-event-look-at')}</p>}
                  {selectedEvent && <EventEvidence event={selectedEvent} traceId={sourceTraceId} />}
                  {relatedNodes.map(node => <section key={node.sessionId} className="space-y-1 border-t border-border pt-3 text-sm">
                    <h3 className="break-words font-medium">{node.name}</h3>
                    <p className="break-all text-foreground-muted">{node.sessionId}</p>
                    {node.traceId
                      ? <Link className="text-primary hover:underline" href={traceHref(node.traceId, node.spanId)}>{translate('observation.collaboration-explorer.view-original-trace')}</Link>
                      : <p className="break-words text-foreground-muted">{node.message || (node.traceResolution === 'resolved' ? translate('observation.collaboration-explorer.no-trace-id-is-available') : translate('observation.collaboration-explorer.execution-details-are-not-linked-yet'))}</p>}
                  </section>)}
                  {sourceTraceId && selection && <OriginalEvidence key={JSON.stringify([selection.kind, selection.id, sourceTraceId, evidenceRevision])}
                    projectId={projectId} traceId={sourceTraceId} location={location} />}
                </aside>
              </div>
              <section className="space-y-2 rounded-md border border-[var(--card-border)] bg-card p-4">
                <h2 className="font-semibold">{translate('observation.collaboration-explorer.relationship-events')}</h2>
                <p className="text-xs text-foreground-muted">{translate('observation.collaboration-explorer.event-list-note')}</p>
                {!events.length && <p className="text-sm text-foreground-muted">{translate('observation.collaboration-explorer.no-relationship-events-to-display')}</p>}
                {events.map(event => <button type="button" key={event.eventId}
                  aria-pressed={selectedEvent?.eventId === event.eventId}
                  className="block w-full rounded-md border border-border p-3 text-left hover:bg-background-secondary aria-pressed:border-primary"
                  onClick={() => select({ kind: 'event', id: event.eventId })}>
                  <span className="block break-all text-sm">{nativeTraceId ? nodes.get(event.fromSessionId)?.name ?? event.fromSessionId : event.fromSessionId}
                    {" → "}{nativeTraceId ? nodes.get(event.toSessionId)?.name ?? event.toSessionId : event.toSessionId} · {event.description}</span>
                  <span className="text-xs text-foreground-muted">{anchorLabels(translate)[event.fromAnchor.status] ?? event.fromAnchor.status} · {event.sources.map(source => sourceLabel(translate, source)).join(' + ')}</span>
                </button>)}
                {graph.nextOffset !== null && <Button variant="outline" disabled={busy} onClick={() => {
                  if (graph.nextOffset !== null) void load(graph.nextOffset);
                }}>{nativeTraceId
                  ? translate('observation.collaboration-explorer.load-more-native-calls', { loaded: events.length, total: graph.total })
                  : translate('observation.collaboration-explorer.load-more-reported-events') + graph.events.length + ' / ' + graph.total + '）'}</Button>}
              </section>
            </>}
          </div>
      </PageContainer>
    </main>
  );
}

function EventEvidence({ event, traceId }: { event: CollaborationEvent; traceId?: string }) {
  const { t: translate } = useI18n();
  const { fromAnchor: anchor } = event;
  return (
    <div className="space-y-2 break-words text-sm">
      <h3 className="font-medium">{event.description}</h3>
      <p className="break-all">{event.fromSessionId} → {event.toSessionId}</p>
      <p>{translate('observation.collaboration-explorer.event-sources', { sources: event.sources.map(source => sourceLabel(translate, source)).join('、') })}</p>
      <p className="text-foreground-muted">{anchorLabels(translate)[anchor.status] ?? anchor.status}{anchor.message ? ' · ' + anchor.message : ''}</p>
      {traceId && anchor.spanId && <Link className="text-primary hover:underline" href={traceHref(traceId, anchor.spanId)}>
        {translate('observation.collaboration-explorer.view-source-step')}
      </Link>}
      {anchor.position && <p>{translate('observation.collaboration-explorer.related-steps')}{" "}{anchor.position.interactionIndex + 1}</p>}
      {anchor.orderIndex !== undefined && <p>{translate('observation.collaboration-explorer.inferred-call')}{" "}{anchor.orderIndex}{" "}{translate('observation.collaboration-explorer.punctuation')}</p>}
      {event.observedAt && <p>{translate('observation.collaboration-explorer.occurred-at')}{" "}{event.observedAt}</p>}
      {event.receivedAt && <p>{translate('observation.collaboration-explorer.received-at')}{" "}{event.receivedAt}</p>}
      <p className="break-all text-xs text-foreground-muted">{translate('observation.collaboration-explorer.event-id', { id: event.eventId })}</p>
      {event.content && <div>
        <h4 className="font-medium">{translate('observation.collaboration-explorer.reported-content')}</h4>
        <p className="whitespace-pre-wrap">{event.content}</p>
      </div>}
      {event.fromLocator != null && <details>
        <summary>{translate('observation.collaboration-explorer.report-location')}</summary>
        <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(event.fromLocator, null, 2)}</pre>
      </details>}
      {!!anchor.candidates?.length && <details>
        <summary>{translate('observation.collaboration-explorer.candidates')}</summary>
        <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(anchor.candidates, null, 2)}</pre>
      </details>}
    </div>
  );
}

function OriginalEvidence({ projectId, traceId, location }: {
  projectId: string;
  traceId: string;
  location: CollaborationEvidenceLocation;
}) {
  const { t } = useI18n();
  const [body, setBody] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const isStep = location.kind !== 'execution';
  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    if (request.current) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError(undefined);
    try {
      const data = await evidence.session(projectId, traceId, controller.signal);
      if (controller.signal.aborted) return;
      setBody(collaborationEvidenceBody(data, location) ?? null);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="space-y-2 border-t border-border pt-3">
    <Button size="sm" variant="outline" disabled={busy} onClick={() => void load()}>
      {t(busy ? 'common.loading' : isStep ? 'observation.collaboration-explorer.view-original-step-content' : 'observation.collaboration-explorer.view-original-execution-content')}
    </Button>
    {error !== undefined && <p role="alert" className="break-words text-xs text-error">{errorMessage(error)}</p>}
    {body === null || Array.isArray(body) && body.length === 0 ? <p className="text-xs text-foreground-muted">{t('observation.collaboration-explorer.original-evidence-unavailable')}</p>
      : body !== undefined && <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background-secondary p-2 text-xs">{JSON.stringify(body, null, 2)}</pre>}
  </div>;
}
