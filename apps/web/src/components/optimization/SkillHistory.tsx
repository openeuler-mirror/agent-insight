'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useCallback, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatMetric, InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { createSkillWorkflowApi } from '@/lib/api/skill-workflows';

const api = createSkillWorkflowApi();
const statuses = (t: Translate) => ({ evaluating: t('optimization.skillHistory.evaluating'), passed: t('optimization.skillCandidateRecords.passed'), failed: t('optimization.skillCandidateRecords.failed'), unscored: t('optimization.skillHistory.notEvaluated') });

export function SkillHistory({ projectId, initialName }: { projectId: string; initialName: string }) {
  const { localeTag, t } = useI18n();
  const [name, setName] = useState(initialName);
  const [cursors, setCursors] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const cursor = cursors.at(-1);
  const read = useCallback((signal: AbortSignal) => api.history(projectId, name, cursor, signal), [projectId, name, cursor, refresh]);
  const result = useInsightRead(read, !!name);
  const data = result?.data;

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setName(String(new FormData(event.currentTarget).get('name') ?? '').trim());
    setCursors([]);
    setRefresh(value => value + 1);
  }

  return (
    <>
      <Link href="/skills" className="mb-3 self-start text-sm text-primary hover:underline">{t('optimization.skillHistory.backToSkillLibrary')}</Link>
      <PageHeader title={t('nav.skillHistory')} description={name} />
      <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={search}>
        <label className="grid gap-1 text-sm">{t('optimization.skillHistory.skillName')}<Input name="name" defaultValue={initialName} required maxLength={256} /></label>
        <Button type="submit" size="sm">{t('optimization.skillHistory.searchExecutionHistory')}</Button>
      </form>
      {name && <InsightReadState state={result} loading={t('optimization.skillHistory.loadingSkillExecutionHistory')} />}
      {data && (data.items.length ? (
        <div className="overflow-auto rounded-md border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-background-secondary"><tr>
              {[t('optimization.skillHistory.executionId'), t('optimization.skillHistory.agentPlatform'), t('tracePage.columnTime'), t('dashboard.table.userInput'), t('tracePage.filterStatus'), t('metrics.latency'), t('optimization.skillHistory.score')].map(title =>
                <th scope="col" className="whitespace-nowrap p-2" key={title}>{title}</th>,
              )}
            </tr></thead>
            <tbody>
              {data.items.map(item => (
                <tr key={item.executionId} className="border-t border-border">
                  <td className="max-w-48 break-all p-2 font-mono text-xs">
                    {item.traceId ? <Link href={'/trace/' + encodeURIComponent(item.traceId)} className="text-primary hover:underline">{item.executionId}</Link> : item.executionId}
                  </td>
                  <td className="whitespace-nowrap p-2">{[item.agentName, item.platform].filter(Boolean).join(' / ') || '—'}</td>
                  <td className="whitespace-nowrap p-2">{new Date(item.timestamp).toLocaleString(localeTag)}</td>
                  <td className="max-w-80 break-words p-2">{item.input || '—'}</td><td className="p-2">{statuses(t)[item.status]}</td>
                  <td className="whitespace-nowrap p-2">{formatMetric(item.latencyMs ?? null, ' ms')}</td>
                  <td className="p-2">{formatMetric(item.answerScore === undefined ? null : item.answerScore * 100, '%')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-foreground-muted">{t('optimization.skillHistory.thisSkillHasNoExecutionsYet')}</p>)}
      {(cursors.length > 0 || data?.nextCursor) && <div className="mt-3 flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={!cursors.length || !result}
          onClick={() => setCursors(previous => previous.slice(0, -1))}>{t('dashboard.table.previous')}</Button>
        <span className="text-sm text-foreground-muted">{t('platform.clientInventory.page') + ' '}{cursors.length + 1}{' ' + t('optimization.skillHistory.pages')}</span>
        <Button size="sm" variant="outline" disabled={!data?.nextCursor} onClick={() => {
          const next = data?.nextCursor;
          if (next) setCursors(previous => [...previous, next]);
        }}>{t('dashboard.table.next')}</Button>
      </div>}
    </>
  );
}
