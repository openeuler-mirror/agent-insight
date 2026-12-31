'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { linkedMemberSpans } from '@/lib/modules/observation/trace-detail';
import { useI18n } from '@/i18n/provider';
import { createObservationClient, type TeamRunEvidence, type ObservationSpan } from '@/lib/api/modules/observation/observation';

const api = createObservationClient();
type Execution = TeamRunEvidence['executions'][number];

// Only the read service can establish cross-Trace links. Never join executions
// by member name, by time, or by the presence of the same Skill.
export type TeamLinks = { parent?: Execution; children: Execution[] };
type Snapshot = TeamLinks & { key: string; spans: ObservationSpan[]; incomplete: boolean };
const empty: Snapshot = { key: '', children: [], spans: [], incomplete: false };

export function useRelatedTeamAgents(projectId: string, root?: ObservationSpan, revision?: string, inline = false) {
  const attributes = root?.attributes;
  const role = attributes?.['openjiuwen.execution.subject.kind'];
  const enabled = (role === 'team_leader' || role === 'team_member') && !root?.parentSpanId &&
    ['openjiuwen.request.id', 'device.id', 'evaluation.run_id', 'evaluation.case_id', 'agentteam.team.id']
      .every(key => !!attributes?.[key]);
  const key = JSON.stringify([projectId, root?.traceId, revision, inline]);
  const [snapshot, setSnapshot] = useState(empty);
  useEffect(() => {
    if (!enabled || !revision || !root) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read(anchor: ObservationSpan) {
      const result = await api.teamEvidence(projectId, anchor.traceId, signal);
      while (result.nextCursor && result.nextCursor < result.executionsTotal && !signal.aborted) {
        const next = await api.teamEvidence(projectId, anchor.traceId, signal, { cursor: result.nextCursor, revision: result.revision });
        result.executions.push(...next.executions);
        result.nextCursor = next.nextCursor;
      }
      if (result.traceRevision !== revision || result.traceId !== anchor.traceId) {
        if (!signal.aborted) setSnapshot({ ...empty, key, incomplete: true });
        return;
      }
      const external = result.executions.filter(item => item.traceId !== anchor.traceId);
      const leaders = external.filter(item => item.kind === 'team_leader');
      const parent = role === 'team_member' && leaders.length === 1 ? leaders[0] : undefined;
      const children = role === 'team_leader' ? external.filter(item => item.kind === 'team_member') : [];
      const spans: ObservationSpan[] = [];
      const joined = new Set<string>();
      // Bound extra reads. Leave large or changed traces accessible via the
      // original verified links instead of folding partial data into totals.
      if (inline && !result.incomplete && !result.conflicts) {
        for (const id of new Set(children.map(item => item.traceId))) {
          if (signal.aborted || spans.length >= 1000) break;
          try {
            let detail = await api.spanPage(projectId, id, {}, signal);
            if (detail.nextSpanCursor && (detail.spanCount ?? Infinity) <= 1000 - spans.length) {
              detail = await api.detail(projectId, id, signal);
            }
            if (detail.traceId !== id || detail.spans.length > 1000 - spans.length) continue;
            const linked = linkedMemberSpans(anchor, result, detail);
            if (linked.length) {
              spans.push(...linked);
              joined.add(id);
            }
          } catch {
            if (signal.aborted) return;
          }
        }
      }
      const separate = children.filter(item => !joined.has(item.traceId));
      if (!signal.aborted) setSnapshot({ key, spans, parent, children: separate,
        incomplete: separate.length > 0 || result.incomplete || !!result.conflicts });
    }
    void read(root).catch(() => { if (!signal.aborted) setSnapshot({ ...empty, key, incomplete: true }); });
    return () => controller.abort();
  }, [enabled, projectId, root, revision, role, inline, key]);
  return enabled && snapshot.key === key ? snapshot : empty;
}

export function ExternalAgentLink({ item }: { item: Execution }) {
  const { t } = useI18n();
  const name = item.subject.startsWith('team-member:') ? item.subject.split(':').at(-1) : item.subject;
  return <Link className="flex items-center justify-between rounded-md border border-border bg-background-secondary p-2 text-sm hover:bg-background-tertiary"
    href={'/trace/' + encodeURIComponent(item.traceId) + '?' + new URLSearchParams({ spanId: item.spanId })}>
    <span className="truncate font-medium">{name}</span>
    <span className="text-xs text-foreground-muted">{t('traceAgent.externalTrace')} · {item.traceId.slice(0, 8)} ↗</span>
  </Link>;
}
