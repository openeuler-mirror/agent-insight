import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DiagnosisTraceTree, NodeDetailModal, type TraceTreeFrame } from './DiagnosisTraceTree';
import { buildRunTraceNodes, createTraceTreeLookup, flatToTree, type RunTreeSnapshot, type TreeTraceNode } from '@/lib/modules/diagnosis/trace-tree';
import { useLocale } from '@/lib/modules/diagnosis/locale';
import { fetchDiagnosisTraceData as apiFetch } from '@/lib/modules/diagnosis/trace-resource';
import type { TraceEvent } from '@/lib/modules/diagnosis/presentation';
import type { PortraitContext, PortraitKind, PortraitStep, TracePortrait as PortraitData } from '@/lib/modules/diagnosis/trace-portrait';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';

const kinds: Record<PortraitKind, { label: string; fill: string }> = {
  system: { label: '系统提示词', fill: 'bg-group-b/22' },
  user: { label: '用户输入', fill: 'bg-group-b/22' },
  llm: { label: 'LLM', fill: 'bg-group-a/22' },
  tool: { label: '工具', fill: 'bg-warning/16' },
  skill: { label: 'Skill', fill: 'bg-foreground-muted/20' },
  other: { label: '其他', fill: 'bg-background-tertiary' },
};
const stripes =
  '[background-image:repeating-linear-gradient(135deg,transparent_0_5px,color-mix(in_srgb,var(--color-card)_65%,transparent)_5px_8px)] ' +
  'dark:[background-image:repeating-linear-gradient(135deg,transparent_0_5px,color-mix(in_srgb,var(--color-foreground)_17%,transparent)_5px_8px)]';
const typeSwatch = 'h-3 w-5 shrink-0 rounded-xs';
const frames = {
  user: { label: '用户输入', border: 'border-group-b' },
  error: { label: '错误', border: 'border-error', status: 'error' },
  signal: { label: '检测信号', border: 'border-dashed border-warning' },
} as const;
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

type Entry = { id: string; event?: TraceEvent; step?: PortraitStep; context?: PortraitContext };

function appearance(kind: PortraitKind, response?: PortraitStep['response']) {
  const { label, fill } = kinds[kind];
  const variant = response === 'body' ? '正文' : response === 'reasoning' ? '思考' :
    response === 'unavailable' ? '未记录输出' : '';
  const striped = kind === 'system' || response === 'reasoning';
  const surface = response === 'unavailable' ? 'bg-group-a/10' : fill;
  return { label: variant ? `${label} · ${variant}` : label, color: striped ? `${surface} ${stripes}` : surface };
}

const legend = [
  appearance('system'), { ...appearance('user'), color: `${kinds.user.fill} border ${frames.user.border}` },
  { label: '工具调用', color: 'bg-warning/28' }, { label: '工具返回', color: kinds.tool.fill },
  appearance('llm', 'reasoning'), appearance('llm', 'body'),
];

function describe(entry: Entry) {
  const { step, context } = entry;
  return appearance(step?.kind ?? context?.kind ?? 'other', step?.response);
}

type PartType = 'thought' | 'body' | 'model' | 'call' | 'result' | 'step';
type PreviewPart = { entry: Entry; type: PartType; label: string; color: string; weight: number; signalEntries?: Entry[] };

function partSignals({ entry, type, signalEntries }: PreviewPart) {
  const model = modelFields(entry);
  const location = type === 'body' || (type === 'thought' && !model.body) || type === 'model' ? 'model' : type;
  return [...new Set((signalEntries ?? [entry]).flatMap(owner => Object.entries(owner.step?.signalLocations ?? {})
    .filter(([, part]) => part === location).map(([signal]) => signal)))];
}

function previewRounds(entries: Entry[]) {
  const groups: { source?: string; entries: Entry[] }[] = [];
  for (const entry of entries) {
    const ref = entry.event?.meta?.source_refs?.[0];
    const source = ref && JSON.stringify([ref.executionId, ref.interactionIndex ?? ref.spanId, ref.messageIndex]);
    const previous = groups.at(-1);
    if (source && previous?.source === source) previous.entries.push(entry);
    else groups.push({ source, entries: [entry] });
  }
  const projected: { owner: Entry; parts: PreviewPart[]; model?: Entry }[] = [];
  let pending: PreviewPart[] = [];
  let scope: string | undefined;
  function flush() {
    if (pending.length) projected.push({ owner: pending[0].entry, parts: pending });
    pending = [];
  }
  for (const { entries: group } of groups) {
    const first = group[0];
    const nextScope = first.context?.executionId ?? first.event?.meta?.source_refs?.[0]?.executionId ?? first.event?.agent_name;
    if (scope !== nextScope) flush();
    scope = nextScope;
    const model = group.find(entry => entry.step?.preview?.model?.response === 'body') ??
      group.find(entry => entry.step?.preview?.model || entry.step?.kind === 'llm');
    const parts: PreviewPart[] = [];
    const results: PreviewPart[] = [];
    if (model) {
      const { body, reasoning } = modelFields(model);
      const weight = model.step?.preview?.model?.weight ?? model.step?.weight ?? 1;
      const textSize = (body?.length ?? 0) + (reasoning?.length ?? 0);
      if (reasoning) parts.push({ entry: model, type: 'thought', ...appearance('llm', 'reasoning'), weight: weight * reasoning.length / textSize });
      if (body) parts.push({ entry: model, type: 'body', ...appearance('llm', 'body'), weight: weight * body.length / textSize });
      if (!body && !reasoning) parts.push({ entry: model, type: 'model', ...appearance('llm', 'unavailable'), weight });
    }
    for (const entry of group) {
      const preview = entry.step?.preview;
      if (!preview && entry !== model) {
        parts.push({ entry, type: 'step', ...describe(entry), weight: entry.step?.weight ?? entry.context?.weight ?? 1 });
      }
      if (preview?.call) parts.push({ entry, type: 'call', label: '工具调用 · ' + (entry.step?.tool ?? '工具'), color: 'bg-warning/28', weight: preview.call });
      if (preview?.result) results.push({
        entry, type: 'result', label: preview.result.empty ? '工具返回为空' : '工具返回',
        color: kinds.tool.fill, weight: preview.result.weight,
      });
    }
    const rawWeight = [...parts, ...results].reduce((sum, part) => sum + part.weight, 0);
    const recorded = group.reduce((sum, entry) => sum + (entry.step?.weight ?? entry.context?.weight ?? 1), 0);
    if (rawWeight) for (const part of [...parts, ...results]) part.weight *= recorded / rawWeight;
    if (model) {
      for (const part of parts) if (part.entry === model && ['thought', 'body', 'model'].includes(part.type)) part.signalEntries = group;
      projected.push({ owner: first, parts: [...pending, ...parts], model });
      pending = results;
    } else if (first.context?.kind === 'user' || first.step?.kind === 'user' || (!parts.length && results.length)) {
      pending.push(...parts, ...results);
    } else {
      flush();
      projected.push({ owner: first, parts: [...parts, ...results] });
    }
  }
  flush();
  return projected.map(({ owner, parts, model }) => {
    const outputSteps = [...new Set(parts.filter(part => part.type !== 'result' && part.entry.step?.kind !== 'user')
      .flatMap(part => part.entry.event ? [part.entry.event.step_index] : []))];
    const label = outputSteps.length > 1 ? `步骤 ${outputSteps[0]}–${outputSteps.at(-1)}` :
      outputSteps.length ? `步骤 ${outputSteps[0]}` :
      owner.context ? kinds[owner.context.kind].label : owner.step?.kind === 'user' ? '用户输入' : '工具返回';
    return {
      id: owner.id + ':' + parts[0]?.type + ':' + (model ? 'model' : 'entry'),
      label, parts,
      weight: parts.reduce((sum, part) => sum + part.weight, 0),
      minWidth: parts.length * 6 + 4,
    };
  });
}

function modelFields({ event, step }: Entry) {
  const model = step?.preview?.model ?? step;
  const response = model?.response;
  return {
    response,
    body: response === 'body' ? model?.body ?? (step?.preview ? event?.belief : event?.output || event?.belief) : undefined,
    reasoning: model?.reasoning ?? (response === 'reasoning' ? event?.belief : undefined),
    input: step?.preview ? undefined : event?.input,
  };
}

function frameFor(part: PreviewPart, signals: readonly string[]) {
  if (part.type === 'result' && part.entry.step?.error) return frames.error;
  if (signals.length) return frames.signal;
  if ((part.entry.step?.kind ?? part.entry.context?.kind) === 'user') return frames.user;
}

function signalName(id: string, names: PortraitData['signalNames']) {
  return names && Object.hasOwn(names, id) ? names[id] : id;
}

function nodeKindFor(part: PreviewPart) {
  if (part.type === 'call' || part.type === 'result') return 'tool';
  if (part.type === 'thought' || part.type === 'body' || part.type === 'model') return 'llm';
  const kind = part.entry.step?.kind;
  return kind === 'other' ? undefined : kind;
}

export function TracePortrait({ url, events, focusStep, trajectoryReady, profileReady }: {
  url: string; events: TraceEvent[]; focusStep?: number; trajectoryReady: boolean; profileReady: boolean;
}) {
  const ui = useDiagnosisText();
  const { locale } = useLocale();
  const previewLabel = (value: string) => {
    const range = /^步骤 (\d+)(?:–(\d+))?$/.exec(value);
    if (range) return ui('diagnosis.workbench.e0edf78d19',{value0:range[1]}) + (range[2] ? '–'+range[2] : '');
    return value.split(' · ').map(part => ui.label(part)).join(' · ');
  };
  const [portrait, setPortrait] = useState<PortraitData>();
  const [error, setError] = useState('');
  const [treeSnapshot, setTreeSnapshot] = useState<RunTreeSnapshot>();
  const [treeError, setTreeError] = useState('');
  const [navigationError, setNavigationError] = useState('');
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(() => new Set());
  const [selection, setSelection] = useState<{ node: TreeTraceNode }>();
  const [modalNode, setModalNode] = useState<TreeTraceNode>();
  const traceNodeEls = useRef(new Map<string, HTMLDivElement>());
  const eventDetail = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!trajectoryReady) return;
    const controller = new AbortController();
    apiFetch(url + (url.includes('?') ? '&' : '?') + 'portrait=1', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(ui("diagnosis.workbench.8a57726103"));
        return response.json() as Promise<PortraitData>;
      })
      .then(value => { if (!controller.signal.aborted) { setPortrait(value); setError(''); } })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [url, trajectoryReady, profileReady]);
  useEffect(() => {
    if (!trajectoryReady) return;
    const controller = new AbortController();
    apiFetch(url + (url.includes('?') ? '&' : '?') + 'tree=1', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(ui("diagnosis.workbench.e61f12bdfe"));
        return response.json() as Promise<RunTreeSnapshot>;
      })
      .then(snapshot => { if (!controller.signal.aborted) {
        setTreeSnapshot(snapshot);
        if (snapshot.team) setCollapsedNodes(new Set(buildRunTraceNodes(snapshot, locale)
          .filter(node => node.kind === 'agent' && node.depth === 1).map(node => node.id)));
      } })
      .catch(error => { if (!controller.signal.aborted) setTreeError(error.message); });
    return () => controller.abort();
  }, [url, trajectoryReady]);
  const nodes = useMemo(() => treeSnapshot ? buildRunTraceNodes(treeSnapshot, locale) : [], [treeSnapshot, locale]);
  const { roots, nodeMap } = useMemo(() => flatToTree(nodes), [nodes]);
  const selectNode = useCallback((nodeId: string) => {
    const node = nodeMap.get(nodeId);
    if (!node) return;
    setNavigationError('');
    setCollapsedNodes(current => {
      const next = new Set(current);
      for (let parent = node.parentId; parent; parent = nodeMap.get(parent)?.parentId) next.delete(parent);
      return next;
    });
    setSelection({ node });
    setModalNode(node);
  }, [nodeMap]);
  useEffect(() => {
    if (!selection) return;
    const frame = requestAnimationFrame(() => traceNodeEls.current.get(selection.node.id)?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [selection]);
  const byStep = new Map(portrait?.steps.map(step => [step.step, step]));
  const contexts = new Map<number | null, Entry[]>();
  for (const context of portrait?.context ?? []) {
    const list = contexts.get(context.beforeStep) ?? [];
    list.push({ id: 'context-' + context.id, context });
    contexts.set(context.beforeStep, list);
  }
  const entries: Entry[] = events.flatMap(event => [
    ...(contexts.get(event.step_index) ?? []),
    { id: event.event_id, event, step: byStep.get(event.step_index) },
  ]);
  entries.push(...(contexts.get(null) ?? []));
  const rounds = previewRounds(entries);
  const lookup = useMemo(() => treeSnapshot && createTraceTreeLookup(nodes, treeSnapshot), [nodes, treeSnapshot]);
  const treeFrames = new Map<string, TraceTreeFrame>();
  const treeSignals = new Map<string, Set<string>>();
  function addSignals(nodeId: string, signals: readonly string[]) {
    if (!signals.length) return;
    const stored = treeSignals.get(nodeId) ?? new Set<string>();
    signals.forEach(signal => stored.add(signal));
    treeSignals.set(nodeId, stored);
  }
  for (const node of nodes) {
    if (node.kind === 'user') treeFrames.set(node.id, frames.user);
  }
  if (lookup) {
    for (const { parts } of rounds) {
      for (const part of parts) {
        const event = part.entry.event;
        const signals = partSignals(part);
        const frame = frameFor(part, signals);
        if (!frame || frame === frames.user || !event) continue;
        const node = lookup(event, nodeKindFor(part));
        if (!node) continue;
        addSignals(node.id, signals);
        if (treeFrames.get(node.id) !== frames.error) treeFrames.set(node.id, frame);
      }
    }
    for (const { event, step } of entries) {
      // A combined model/tool step needs a location to distinguish its rows.
      if (!event || !step?.signals.length || step.preview?.model) continue;
      const signals = step.signals.filter(signal => !step.signalLocations?.[signal]);
      if (!signals.length) continue;
      const node = lookup(event, step.kind === 'other' ? undefined : step.kind);
      if (node) addSignals(node.id, signals);
    }
  }
  for (const [id, signals] of treeSignals) {
    treeFrames.set(id, {
      ...(treeFrames.get(id) ?? frames.signal),
      signals: [...signals].map(signal => ({ id: signal, label: signalName(signal, portrait?.signalNames) })),
    });
  }
  const requestedEvent = focusStep === undefined ? undefined : events.find(event => event.step_index === focusStep);
  const requestedKind = requestedEvent && byStep.get(requestedEvent.step_index)?.kind;
  const requestedNode = requestedEvent && lookup?.(requestedEvent, requestedKind === 'other' ? undefined : requestedKind);
  const readyForStep = Boolean((treeSnapshot || treeError) && (portrait || error));
  const unmatchedEvent = readyForStep && !requestedNode ? requestedEvent : undefined;
  const modalStatus = modalNode && treeFrames.get(modalNode.id)?.status;
  useEffect(() => {
    if (!readyForStep || !requestedEvent) return;
    const frame = requestAnimationFrame(() => {
      if (requestedNode) selectNode(requestedNode.id);
      else {
        eventDetail.current?.focus({ preventScroll: true });
        eventDetail.current?.scrollIntoView({ block: 'center' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [readyForStep, requestedEvent, requestedNode, selectNode]);
  const values = [
    { label: ui("diagnosis.workbench.fe49c9df8c"), value: portrait?.userInteractions },
    { label: ui("diagnosis.workbench.3d4d1075e7"), value: portrait?.toolCalls },
    { label: ui("diagnosis.workbench.87ac7aa149"), value: portrait?.llmCalls },
    { label: ui("diagnosis.workbench.9c1ab7bebb"), value: portrait?.steps.filter(step => step.conclusion && (step.response === 'body' || step.preview?.model?.response === 'body')).length },
    { label: ui("diagnosis.workbench.544b5247f8"), value: portrait?.toolErrors, accent: portrait?.toolErrors ? 'text-[var(--tag-red-fg)]' : undefined },
    { label: ui("diagnosis.workbench.39470d82a2"), value: portrait?.signalCount, accent: portrait?.signalCount ? 'text-[var(--tag-amber-fg)]' : undefined },
  ];
  function show(part: PreviewPart) {
    const { event, context } = part.entry;
    const target = event ?? (context && events.find(event => event.step_index === context.beforeStep));
    const node = target && (lookup?.(target, nodeKindFor(part)) ?? (context && lookup?.(target, 'llm')));
    if (node) selectNode(node.id);
    else setNavigationError(ui("diagnosis.workbench.66ca1a9c2d"));
  }

  return <section aria-label={ui("diagnosis.workbench.4e70553be5")} className="@container mb-5 space-y-4">
    <dl className="grid grid-cols-1 gap-2 @min-[190px]:grid-cols-2 @min-[255px]:grid-cols-3">
      {values.map(({ label, value, accent }) => <div key={label} className="min-w-0 rounded-[9px] bg-background-secondary px-3 py-2 ring-1 ring-inset ring-border [overflow-wrap:anywhere]">
        <dt className="text-xs text-foreground-secondary">{ui.label(label)}</dt>
        <dd className={`mt-1 font-mono text-base font-semibold tabular-nums ${accent ?? ''}`}>
          {ui.label(value == null ? '—' : number.format(value))}
        </dd>
      </div>)}
    </dl>
    {error && <p role="status" className="text-xs text-warning">{ui.label(error)}</p>}
    {entries.length > 0 && <section className="space-y-3 rounded-lg border border-card-border p-3" aria-label={ui("diagnosis.workbench.22d7e54abc")}>
      <h3 className="font-semibold">{ui("diagnosis.workbench.504c0c696b")}</h3>
      <div className="overflow-x-auto rounded-md bg-background-secondary px-1 py-0.5">
        <div className="flex gap-1 px-0.5 py-1" style={{ minWidth: rounds.reduce((sum, round) => sum + round.minWidth + 4, 0) }}>
          {rounds.map(round => <div key={round.id} role="group"
            aria-label={previewLabel(round.label)}
            className="flex h-7 gap-px rounded-sm border border-card-border bg-card p-0.5"
            style={{ flexGrow: round.weight, flexBasis: 0, minWidth: round.minWidth }}>
            {round.parts.map(part => {
              const { entry, type, label, color, weight } = part;
              const signals = partSignals(part);
              const frame = frameFor(part, signals);
              const stepLabel = entry.event ? ui("diagnosis.workbench.e0edf78d19",{value0:(entry.event.step_index)}) : ui("diagnosis.workbench.d9aa9fe0d6");
              const source = entry.step?.tokenKind === 'recorded' ? ui("diagnosis.workbench.8669fc9247") : entry.step?.tokenKind === 'allocated' ? ui("diagnosis.workbench.3a24e58120") : ui("diagnosis.workbench.b73b8f52b0");
              const info = [stepLabel, label,
                type === 'step' && `${number.format(weight)} Token（${source}）`,
                type === 'result' && entry.step?.error && frames.error.label,
                signals.length > 0 && frames.signal.label,
                ...signals.map(signal => signalName(signal, portrait?.signalNames))].filter(Boolean).join(' · ');
              return <button type="button" key={entry.id + ':' + type} title={previewLabel(info)} aria-label={previewLabel(info)}
                onClick={() => show(part)} style={{ flexGrow: weight, flexBasis: 0 }}
                className={`min-w-1 rounded-xs hover:brightness-95 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary ${color} ${frame ? 'border ' + frame.border : ''}`} />;
            })}
          </div>)}
        </div>
      </div>
      {portrait && <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5 border-t border-card-border pt-3 text-xs text-foreground-secondary">
        {legend.map(({ label, color }) => <span key={label} className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className={`${typeSwatch} ${color}`} />{ui.label(label)}
        </span>)}
        {[frames.error, frames.signal].map(({ label, border }) => <span key={label} title={ui.label(label + ui("diagnosis.workbench.a557745be3"))} className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className={`h-2.5 w-4 rounded-xs border ${border}`} />{ui.label(label)}
        </span>)}
      </div>}
    </section>}
    {navigationError && <p role="status" className="text-xs text-foreground-muted">{ui.label(navigationError)}</p>}
    {trajectoryReady && <section aria-label={ui("diagnosis.workbench.e09006c830")} className="space-y-2">
      <h3 className="font-semibold">{ui("diagnosis.workbench.5bfbab1896")}</h3>
      {unmatchedEvent && <section ref={eventDetail} tabIndex={-1} aria-label={ui.label(ui("diagnosis.workbench.f237067bf0",{value0:(unmatchedEvent.step_index)}))}
        className="space-y-2 rounded-md border border-primary-border bg-primary-subtle p-3">
        <h4 className="font-medium">{ui("diagnosis.workbench.f223140451")}{ui.label(unmatchedEvent.step_index)} · {ui.label(unmatchedEvent.agent_name)}</h4>
        <p className="text-xs text-foreground-secondary">{ui("diagnosis.workbench.984b535e10")}</p>
        <pre className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
          {ui.label([...new Set([unmatchedEvent.input, unmatchedEvent.belief, unmatchedEvent.output, unmatchedEvent.error].filter(Boolean))].join('\n') || ui("diagnosis.workbench.d83ef7f74a"))}
        </pre>
      </section>}
      {treeSnapshot?.team && <div className="flex flex-wrap items-center gap-3 text-xs text-foreground-secondary">
        <span>{ui('diagnosis.team.counts', { agents: treeSnapshot.team.agents, models: treeSnapshot.team.models })}</span>
        {treeSnapshot.team.coverage === 'native' && treeSnapshot.team.nativeTraceId &&
          <a className="text-primary" href={'/trace/' + encodeURIComponent(treeSnapshot.team.nativeTraceId)}>{ui('diagnosis.team.native')}</a>}
        {['history', 'conflict'].includes(treeSnapshot.team.coverage ?? '') &&
          <span role="status" className="text-warning">{ui(treeSnapshot.team.coverage === 'history'
            ? 'diagnosis.team.history' : 'diagnosis.team.conflict')}</span>}
      </div>}
      {treeError ? <p role="alert" className="text-xs text-warning">{ui.label(treeError)}</p> :
        <DiagnosisTraceTree roots={roots} locale={locale} loading={!treeSnapshot} scrollable={false} frames={treeFrames}
          collapsedNodes={collapsedNodes}
          onToggleCollapse={id => setCollapsedNodes(current => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })}
          onNodeClick={setModalNode}
          highlightNodeId={selection?.node.id ?? null} traceNodeEls={traceNodeEls} />}
    </section>}
    {modalNode && <NodeDetailModal node={modalStatus ? { ...modalNode, status: modalStatus } : modalNode}
      locale={locale} onClose={() => setModalNode(undefined)} />}
  </section>;
}
