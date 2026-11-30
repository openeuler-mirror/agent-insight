'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/provider';
import type { ObservationSpan } from '@/lib/api/observation';

const pageSize = 100;
const kinds = ['agent', 'message', 'model', 'tool', 'span'] as const;
type Kind = typeof kinds[number];

function spanKind(span: ObservationSpan): Kind {
  const { attributes } = span;
  const operation = attributes['gen_ai.operation.name'];
  if (typeof attributes.executionId === 'string' || attributes.kind === 'agent' || operation === 'invoke_agent' || operation === 'create_agent' || operation === 'execute_agent') return 'agent';
  if (attributes.kind === 'tool' || operation === 'execute_tool') return 'tool';
  if (attributes.kind === 'llm' || operation === 'chat' || operation === 'generate_content' || operation === 'text_completion') return 'model';
  if (attributes.role) return 'message';
  return 'span';
}

function indexedSpans(spans: readonly ObservationSpan[]) {
  const items = spans.map(span => ({
    span, kind: spanKind(span), start: BigInt(span.startTimeUnixNano),
    end: span.endTimeUnixNano === undefined ? undefined : BigInt(span.endTimeUnixNano),
  }));
  items.sort((a, b) => a.start === b.start ? a.span.spanId.localeCompare(b.span.spanId) : a.start < b.start ? -1 : 1);
  const byId = new Map(items.map(item => [item.span.spanId, item]));
  const first = items[0]?.start ?? 0n;
  const last = items.reduce((latest, item) => (item.end ?? item.start) > latest ? item.end ?? item.start : latest, first);
  const children = new Map<string | undefined, string[]>();
  for (const { span } of items) {
    const parentId = span.parentSpanId && byId.has(span.parentSpanId) ? span.parentSpanId : undefined;
    const siblings = children.get(parentId) ?? [];
    siblings.push(span.spanId);
    children.set(parentId, siblings);
  }
  const ordered: { id: string; depth: number }[] = [];
  const stack: typeof ordered = [];
  const visited = new Set<string>();
  function walk(id: string) {
    stack.push({ id, depth: 0 });
    while (stack.length) {
      const row = stack.pop()!;
      if (visited.has(row.id)) continue;
      visited.add(row.id);
      ordered.push(row);
      const nested = children.get(row.id) ?? [];
      for (let index = nested.length - 1; index >= 0; index--) stack.push({ id: nested[index], depth: row.depth + 1 });
    }
  }
  for (const id of children.get(undefined) ?? []) walk(id);
  for (const id of byId.keys()) if (!visited.has(id)) walk(id);
  return { items, byId, ordered, first, duration: last - first };
}

function shownPayload(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
}

function SpanDetail({ span, selectParent, canSelectParent }: {
  span: ObservationSpan;
  selectParent: (id: string) => void;
  canSelectParent: boolean;
}) {
  const { t } = useI18n();
  const fields = span.attributes;
  const interaction = fields.interaction && typeof fields.interaction === 'object'
    ? fields.interaction as Record<string, unknown> : {};
  const entries: [string, unknown][] = [
    [t('observation.trace-timeline.input'), fields.input ?? fields.query ?? interaction.input ?? fields['gen_ai.input.messages']],
    [t('observation.trace-timeline.output'), fields.output ?? fields.finalResult ?? interaction.output ?? fields['gen_ai.output.messages']],
    [t('observation.trace-timeline.message'), interaction.content ?? fields.content],
    [t('observation.trace-timeline.tool-calls'), interaction.tool_calls ?? interaction.parts ?? fields['gen_ai.tool.call.arguments']],
    [t('observation.trace-timeline.reasoning'), interaction.reasoning ?? interaction.reasoning_content],
  ];
  return <section aria-label={t('observation.trace-timeline.step-details')} className="space-y-3 border-t border-border bg-background-secondary px-4 py-4">
    <h3 className="break-words font-medium">{span.name || t('observation.trace-workspace.untitled-span')}</h3>
    <dl className="grid gap-2 text-xs sm:grid-cols-2">
      <div><dt className="text-foreground-muted">Span ID</dt><dd className="break-all font-mono">{span.spanId}</dd></div>
      <div><dt className="text-foreground-muted">{t('observation.trace-workspace.parent-span-id')}</dt><dd className="break-all font-mono">
        {span.parentSpanId && canSelectParent
          ? <button type="button" className="text-primary hover:underline" onClick={() => selectParent(span.parentSpanId!)}>{span.parentSpanId}</button>
          : span.parentSpanId || t('observation.trace-workspace.root-span')}
      </dd></div>
      <div><dt className="text-foreground-muted">{t('observation.trace-workspace.start-time-unix-nanoseconds')}</dt><dd className="break-all font-mono">{span.startTimeUnixNano}</dd></div>
      <div><dt className="text-foreground-muted">{t('observation.trace-workspace.end-time-unix-nanoseconds')}</dt><dd className="break-all font-mono">{span.endTimeUnixNano ?? t('observation.trace-timeline.end-not-reported')}</dd></div>
    </dl>
    {entries.filter(([, value]) => value != null && value !== '').map(([label, value]) => <details key={label} open className="rounded-md border border-border bg-card p-3">
      <summary className="cursor-pointer text-xs font-semibold">{label}</summary>
      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{shownPayload(value)}</pre>
    </details>)}
    <details className="rounded-md border border-border bg-card p-3">
      <summary className="cursor-pointer text-xs font-semibold">{t('observation.trace-timeline.span-attributes')}</summary>
      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{shownPayload(fields)}</pre>
    </details>
  </section>;
}

export function TraceTimeline({ spans, initialSpanId }: { spans: readonly ObservationSpan[]; initialSpanId?: string }) {
  const { t, localeTag } = useI18n();
  const [mode, setMode] = useState<'time' | 'tree'>('time');
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<Kind | ''>('');
  const [selected, setSelected] = useState(initialSpanId);
  const [limit, setLimit] = useState(pageSize);
  const detailsRef = useRef<HTMLDivElement>(null);
  useEffect(() => setSelected(initialSpanId), [initialSpanId]);
  const data = useMemo(() => indexedSpans(spans), [spans]);
  const selectedSpan = data.byId.get(selected ?? '')?.span ?? (spans.length === 1 ? spans[0] : undefined);
  const selectedId = selected && selectedSpan?.spanId;
  useEffect(() => {
    if (selectedId) detailsRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);
  const query = filter.trim().toLocaleLowerCase(localeTag);
  const rows = (mode === 'tree' ? data.ordered : data.items.map(({ span }) => ({ id: span.spanId, depth: 0 }))).filter(({ id }) => {
    const item = data.byId.get(id)!;
    return (!kind || item.kind === kind) && (!query ||
      [item.span.name, id, item.span.attributes.role, item.span.attributes['gen_ai.tool.name']].some(value =>
        typeof value === 'string' && value.toLocaleLowerCase(localeTag).includes(query)));
  });
  const number = new Intl.NumberFormat(localeTag, { maximumFractionDigits: 3 });
  const formatDuration = (nanos: bigint) => t('observation.trace-timeline.milliseconds', { value: number.format(Number(nanos) / 1e6) });
  const percent = (nanos: bigint) => data.duration > 0n ? Number(nanos * 10_000n / data.duration) / 100 : 0;

  return <section aria-label={t('observation.trace-timeline.title')} className="border-t border-border">
    <header className="space-y-3 px-4 py-3">
      <h3 className="font-medium">{t('observation.trace-timeline.title')}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={mode === 'time' ? 'default' : 'outline'} aria-pressed={mode === 'time'} onClick={() => { setMode('time'); setLimit(pageSize); }}>
          {t('observation.trace-timeline.chronological')}
        </Button>
        <Button size="sm" variant={mode === 'tree' ? 'default' : 'outline'} aria-pressed={mode === 'tree'} onClick={() => { setMode('tree'); setLimit(pageSize); }}>
          {t('observation.trace-timeline.call-tree')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="h-8 min-w-44 flex-1" aria-label={t('observation.trace-timeline.filter-steps')} placeholder={t('observation.trace-timeline.filter-steps')}
          value={filter} onChange={event => { setFilter(event.target.value); setLimit(pageSize); }} />
        <select className="h-8 rounded-md border border-input bg-background px-2 text-sm" aria-label={t('observation.trace-timeline.filter-kind')}
          value={kind} onChange={event => { setKind(event.target.value as Kind | ''); setLimit(pageSize); }}>
          <option value="">{t('observation.trace-timeline.all-kinds')}</option>
          {kinds.map(value => <option key={value} value={value}>{t('observation.trace-timeline.kind-' + value)}</option>)}
        </select>
      </div>
    </header>
    {initialSpanId && !data.byId.has(initialSpanId) && <p role="alert" className="px-4 py-2 text-sm text-error">
      {t('observation.trace-timeline.step-not-found')}
    </p>}
    {rows.length === 0 && <p className="px-4 py-3 text-sm text-foreground-muted">{t('observation.trace-timeline.no-matching-steps')}</p>}
    <ol className="divide-y divide-border border-t border-border">
      {rows.slice(0, limit).map(({ id, depth }) => {
        const { span, kind, start, end } = data.byId.get(id)!;
        const offset = start - data.first;
        const duration = end === undefined ? undefined : end - start;
        const isSelected = selectedSpan?.spanId === id;
        return <li key={id} id={'span-' + id}>
          <button type="button" aria-pressed={isSelected} onClick={() => setSelected(id)}
            className="grid w-full gap-1 px-4 py-2 text-left text-sm hover:bg-background-secondary aria-pressed:bg-primary-subtle"
            style={{ paddingInlineStart: 16 + Math.min(depth, 8) * 12 }}>
            <span className="flex flex-wrap items-baseline gap-x-2">
              <strong className="break-all">{span.name || t('observation.trace-workspace.untitled-span')}</strong>
              <span className="text-xs text-foreground-muted">{t('observation.trace-timeline.kind-' + kind)}</span>
              <span className="ml-auto text-xs tabular-nums text-foreground-secondary">
                +{formatDuration(offset)}{duration === undefined ? '' : ' · ' + formatDuration(duration)}
              </span>
            </span>
            {mode === 'time' && <span aria-hidden="true" className="relative h-1.5 rounded bg-background-secondary">
              <span className="absolute max-w-full rounded bg-primary" style={{ insetInlineStart: Math.min(99, percent(offset)) + '%', height: '100%',
                width: Math.max(1, percent(duration ?? 0n)) + '%' }} />
            </span>}
          </button>
        </li>;
      })}
    </ol>
    {limit < rows.length && <div className="p-3">
      <Button size="sm" variant="outline" onClick={() => setLimit(value => value + pageSize)}>{t('observation.trace-workspace.load-more')}</Button>
    </div>}
    {selectedSpan && <div ref={detailsRef}><SpanDetail span={selectedSpan}
      canSelectParent={data.byId.has(selectedSpan.parentSpanId ?? '')} selectParent={setSelected} /></div>}
  </section>;
}
