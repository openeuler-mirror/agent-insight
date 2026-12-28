'use client';

import { useI18n } from '@/i18n/provider';
import Link from 'next/link';
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { createSkillWorkflowApi, type SkillExecution, type SkillExecutionSelector } from '@/lib/api/modules/optimization/skill-workflows';
import { createTraceOperations } from '@/lib/api/modules/observation/trace-operations';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { SkillExecutionDrawer } from './SkillExecutionDrawer';

const api = createSkillWorkflowApi();
const traces = createTraceOperations();

const statusMeta = {
  evaluating: { label: 'optimization.skillHistory.running', color: 'b' },
  passed: { label: 'optimization.skillHistory.success', color: 'g' },
  failed: { label: 'tracePage.statusFailed', color: 'r' },
  unscored: { label: 'optimization.skillHistory.notEvaluated', color: 'gr' },
};

export function SkillHistory({ projectId, initialName, initialExecution }: {
  projectId: string; initialName: string; initialExecution?: SkillExecutionSelector;
}) {
  const { localeTag, t } = useI18n();
  const [name, setName] = useState(initialName);
  const [selected, setSelected] = useState<SkillExecution>();
  const [showInitial, setShowInitial] = useState(Boolean(initialExecution));
  const [cursors, setCursors] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const cursor = cursors.at(-1);
  const read = useCallback((signal: AbortSignal) => api.history(projectId, name, cursor, signal), [projectId, name, cursor, refresh]);
  const result = useInsightRead(read, !!name);
  const data = result?.data;
  const readTotal = useCallback((signal: AbortSignal) =>
    traces.statistics(projectId, { skill: name }, signal), [projectId, name, refresh]);
  const { total } = useInsightRead(readTotal, !!name)?.data ?? {};
  const readInitial = useCallback((signal: AbortSignal) =>
    initialExecution ? api.historyExecution(projectId, name, initialExecution, signal) : Promise.resolve(undefined),
  [projectId, name, initialExecution]);
  const lookup = useInsightRead(readInitial, Boolean(name && showInitial));
  const execution = selected ?? (showInitial ? lookup?.data : undefined);

  function openExecution(item: SkillExecution) {
    setShowInitial(false);
    setSelected(item);
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setName(String(new FormData(event.currentTarget).get('name') ?? '').trim());
    setShowInitial(false);
    setSelected(undefined);
    setCursors([]);
    setRefresh(value => value + 1);
  }

  return <>
    <WorkspaceTopBar title={name ? t('nav.skillHistory') + ' · ' + name : t('nav.skillHistory')} />
    <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
        <Link href="/config/skills" className="ai-btn-s" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 8px' }}>
          <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M9 11L4 7l5-4" />
          </svg>{t('skills.skillLibrary.backToSkillManagement')}
        </Link>
        <div style={{ height: 14, width: 1, background: 'var(--border)' }} />
        <h2 style={{ fontSize: 14, fontWeight: 600, color: 'var(--foreground)' }}>{name || '(' + t('optimization.parity.noSkill') + ')'}</h2>
        {total !== undefined && <span style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>· {t('optimization.parity.executionCount', { count: total })}</span>}
      </div>

      {!initialName && <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={search}>
        <label className="grid gap-1 text-sm">{t('optimization.skillHistory.skillName')}<Input name="name" required maxLength={256} /></label>
        <Button type="submit" size="sm">{t('optimization.skillHistory.searchExecutionHistory')}</Button>
      </form>}
      {name && showInitial && <>
        <InsightReadState state={lookup} loading={t('optimization.skillHistory.loadingSkillExecutionHistory')} />
        {lookup && !('error' in lookup) && !lookup.data &&
          <p role="status" className="mb-3 text-sm text-foreground-muted">{t('optimization.skillHistory.executionUnavailable')}</p>}
      </>}
      {name && <div className="ai-card overflow-auto">
        {!result && <p role="status" className="px-[18px] py-10 text-center text-xs text-foreground-muted">{t('optimization.skillHistory.loading')}</p>}
        {result && 'error' in result && <InsightReadState state={result} loading={t('optimization.skillHistory.loading')} />}
        {data && (data.items.length ? <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
          <thead style={{ background: 'var(--background-secondary)' }}><tr>
            <Th width={140}>{t('optimization.skillHistory.executionId')}</Th>
            <Th width={140}>{t('optimization.skillHistory.agentPlatform')}</Th>
            <Th width={150}>{t('tracePage.columnTime')}</Th>
            <Th width={90}>{t('tracePage.filterStatus')}</Th>
            <Th>{t('optimization.skillHistory.query')}</Th>
            <Th width={70} align="right">{t('optimization.skillHistory.latency')}</Th>
            <Th width={80} align="right">{t('optimization.skillHistory.accuracy')}</Th>
            <Th width={80} align="center">{t('tracePage.columnActions')}</Th>
          </tr></thead>
          <tbody>
            {data.items.map(item => {
              const { label, color } = statusMeta[item.status];
              const id = item.taskId || item.executionId;
              const score = item.answerScore === undefined ? null : Math.round(item.answerScore * 100);
              const scoreColor = item.status === 'passed' ? 'var(--success)' : item.status === 'failed' ? 'var(--error)' : 'var(--foreground-muted)';
              return <tr key={item.executionId} onClick={() => openExecution(item)}
                className="cursor-pointer hover:bg-background-secondary" style={{ borderBottom: '1px solid var(--table-row-border)' }}>
                <Td><span title={id} className="font-mono text-[10.5px] text-foreground-muted">{id.slice(0, 16) || '-'}</span></Td>
                <Td><span className="ai-badge ai-badge-b" style={{ fontSize: 10 }}>{item.agentName || item.platform || '-'}</span></Td>
                <Td><time dateTime={item.timestamp} className="text-[11px] text-foreground-secondary">{new Date(item.timestamp).toLocaleString()}</time></Td>
                <Td><span className={'ai-badge ai-badge-' + color} style={{ fontSize: 10 }}>{t(label)}</span></Td>
                <Td truncate><span title={item.input}>{item.input || '(' + t('optimization.parity.noQuery') + ')'}</span></Td>
                <Td align="right"><span className="font-mono text-[11px]">{(item.latencyMs ?? 0) > 0 ? formatDurationMs(item.latencyMs, localeTag) : '-'}</span></Td>
                <Td align="right"><span style={{ color: scoreColor, fontWeight: 500 }}>{score === null ? '-' : score + '%'}</span></Td>
                <Td align="center"><button type="button" onClick={event => { event.stopPropagation(); openExecution(item); }} className="ai-btn-s"
                  style={{ fontSize: 10.5, padding: '2px 8px' }}>{t('optimization.parity.analyzeExecution')}</button></Td>
              </tr>;
            })}
          </tbody>
        </table> : <p className="px-[18px] py-10 text-center text-xs text-foreground-muted">{t('optimization.skillHistory.thisSkillHasNoExecutionsYet')}</p>)}
      </div>}
      {(cursors.length > 0 || data?.nextCursor) && <div className="mt-3 flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={!cursors.length || !result}
          onClick={() => setCursors(previous => previous.slice(0, -1))}>{t('dashboard.table.previous')}</Button>
        <span className="text-sm text-foreground-muted">{t('platform.clientInventory.page') + ' '}{cursors.length + 1}</span>
        <Button size="sm" variant="outline" disabled={!data?.nextCursor} onClick={() => {
          const next = data?.nextCursor;
          if (next) setCursors(previous => [...previous, next]);
        }}>{t('dashboard.table.next')}</Button>
      </div>}
    </div>
    {execution && <SkillExecutionDrawer key={execution.executionId} projectId={projectId} skill={name} execution={execution}
      onClose={() => { setShowInitial(false); setSelected(undefined); }} />}
  </>;
}

function Th({ children, width, align = 'left' }: { children: ReactNode; width?: number; align?: 'left' | 'right' | 'center' }) {
  return <th scope="col" style={{
    padding: '8px 12px', fontSize: 10.5, fontWeight: 500, color: 'var(--foreground-muted)',
    borderBottom: '1px solid var(--border)', textAlign: align, whiteSpace: 'nowrap', width,
  }}>{children}</th>;
}

function Td({ children, align = 'left', truncate }: { children: ReactNode; align?: 'left' | 'right' | 'center'; truncate?: boolean }) {
  return <td style={{
    padding: '9px 12px', fontSize: 11.5, textAlign: align, color: 'var(--foreground)',
    ...(truncate ? { maxWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } : {}),
  }}>{children}</td>;
}
