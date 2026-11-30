'use client';

import Link from 'next/link';
import { ExecutionEvidence } from '@/components/observation/ExecutionEvidence';
import { DiagnosisConversationForm } from './DiagnosisConversationForm';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { Button } from '@/components/ui/button';
import { createFaultHistoryClient, type DiagnosisConversation, type ObservedExecution } from '@/lib/api/fault-history';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createFaultHistoryClient();
const windows: Record<string, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 };
const labels = (translate: Translate): Record<string, string> => ({ user: translate('diagnosis.fault-history.user-agent'), system: translate('diagnosis.fault-history.system-agent'), yes: translate('diagnosis.fault-history.yes'), no: translate('diagnosis.fault-history.no'), all: translate('diagnosis.fault-history.all') });
const options = (translate: Translate, values: string[]) => values.map(value => ({ value, label: labels(translate)[value] ?? value }));
const hasFault = (record: ObservedExecution) => !!record.failures?.length || (record.toolCallErrorCount ?? 0) > 0;
const agentNames = (record: ObservedExecution) => [record.agentName, record.platform, ...(record.agents ?? [])].filter(Boolean) as string[];

type Selector = { executionId: string } | { taskId: string };

function ReadError({ error, retry }: { error: unknown; retry?(): void }) {
  const { t: translate } = useI18n();
  return <div role="alert" className="space-y-2 break-words text-sm text-error">
    {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('diagnosis.fault-history.this-query-api-is-unavailable')}</p>}
    <p>{errorMessage(error)}</p>
    {error instanceof ApiRequestError && error.status === 401
      ? <Link href="/login" className="text-primary hover:underline">{translate('diagnosis.fault-history.connect-to-project')}</Link>
      : retry && <Button variant="outline" size="sm" onClick={retry}>{translate('diagnosis.fault-history.reload')}</Button>}
  </div>;
}

function Filter({ title, value, choices, change }: {
  title: string; value: string; choices: { value: string; label: string }[]; change(value: string): void;
}) {
  return <label className="flex items-center gap-2 text-sm">
    <span>{title}</span>
    <select className="rounded-md border border-input bg-background px-2 py-1.5" value={value} onChange={event => change(event.target.value)}>
      {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
  </label>;
}

export function FaultHistory({ projectId, selector, initialAgent }: {
  projectId: string; selector?: Selector; initialAgent?: string;
}) {
  const { t: translate } = useI18n();
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/fault" projectId={projectId} />
    <main className="min-w-0 flex-1">
      <PageContainer>
        <PageHeader title={selector ? translate('diagnosis.fault-history.failed-execution-details') : translate('diagnosis.fault-history.execution-diagnosis')}
          description={selector ? undefined : translate('diagnosis.fault-history.view-execution-anomalies-linked-traces-and-saved-diagnosis')}
          actions={<>
            {!selector && <Button size="sm" variant="outline" asChild><Link href="/diagnosis-runs/debug">{translate('diagnosis.fault-history.agent-debugging')}</Link></Button>}
            <Button size="sm" variant="outline" asChild>
              <Link href={selector ? '/fault' : '/diagnosis-runs/new'}>{selector ? translate('diagnosis.fault-history.back-to-the-anomaly-list') : translate('diagnosis.fault-history.start-diagnosis')}</Link>
            </Button>
          </>} />
        {selector ? <ExecutionHistory projectId={projectId} selector={selector} />
          : <ExecutionList projectId={projectId} initialAgent={initialAgent} />}
      </PageContainer>
    </main>
  </div>;
}

function ExecutionList({ projectId, initialAgent }: { projectId: string; initialAgent?: string }) {
  const { t: translate, localeTag } = useI18n();
  const [records, setRecords] = useState<ObservedExecution[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<unknown>();
  const [ownership, setOwnership] = useState('user');
  const [agent, setAgent] = useState(initialAgent || 'all');
  const [skill, setSkill] = useState('all');
  const [platform, setPlatform] = useState('all');
  const [fault, setFault] = useState('yes');
  const [range, setRange] = useState('all');
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (more?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const data = await api.list(projectId, more, controller.signal);
      if (controller.signal.aborted) return;
      setRecords(previous => !more ? data.items : [
        ...new Map([...previous, ...data.items].map(item => [item.executionId, item])).values(),
      ]);
      setCursor(data.nextCursor);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  const visible = useMemo(() => {
    const cutoff = range === 'all' ? -Infinity : Date.now() - windows[range];
    return records.filter(item =>
      Date.parse(item.timestamp) >= cutoff &&
      (ownership === 'all' || (item.ownership ?? 'user') === ownership) &&
      (agent === 'all' || agentNames(item).includes(agent)) &&
      (skill === 'all' || item.skills?.includes(skill)) &&
      (platform === 'all' || item.platform === platform) &&
      (fault === 'all' || hasFault(item) === (fault === 'yes')),
    ).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  }, [records, ownership, agent, skill, platform, fault, range]);
  const names = new Set(records.flatMap(agentNames));
  if (agent !== 'all') names.add(agent);
  const skills = [...new Set(records.flatMap(record => record.skills ?? []))].sort();
  const platforms = [...new Set(records.flatMap(record => record.platform ? [record.platform] : []))].sort();
  const anomalyCount = visible.filter(hasFault).length;
  const failureCounts = new Map<string, number>();
  for (const record of visible) {
    for (const failure of record.failures ?? []) failureCounts.set(failure.type, (failureCounts.get(failure.type) ?? 0) + 1);
  }
  const primary = [...failureCounts].sort((left, right) => right[1] - left[1])[0]?.[0];
  return <div className="space-y-4">
    {records.length > 0 && <>
      <div className="flex flex-wrap gap-4 border-b border-border pb-3 text-sm" aria-label={translate('diagnosis.fault-history.filter-loaded-execution-records')}>
        <Filter title={translate('diagnosis.fault-history.ownership')} value={ownership} choices={options(translate, ['all', 'user', 'system'])} change={setOwnership} />
        <Filter title="Agent" value={agent} choices={options(translate, ['all', ...[...names].sort()])} change={setAgent} />
        <Filter title="Skill" value={skill} choices={options(translate, ['all', ...skills])} change={setSkill} />
        <Filter title={translate('diagnosis.fault-history.platform')} value={platform} choices={options(translate, ['all', ...platforms])} change={setPlatform} />
        <Filter title={translate('diagnosis.fault-history.execution-anomaly')} value={fault} choices={options(translate, ['all', 'yes', 'no'])} change={setFault} />
        <Filter title={translate('diagnosis.fault-history.timestamp')} value={range} choices={[
          { value: 'all', label: translate('diagnosis.fault-history.all') }, { value: '1h', label: translate('diagnosis.fault-history.last-hour') }, { value: '24h', label: translate('diagnosis.fault-history.last-24-hours') },
          { value: '7d', label: translate('diagnosis.fault-history.last-7-days') }, { value: '30d', label: translate('diagnosis.fault-history.last-30-days') },
        ]} change={setRange} />
      </div>
      <p className="text-sm text-foreground-muted">{translate('diagnosis.fault-history.loaded')}{" "}{records.length}{" "}{translate('diagnosis.fault-history.records-matches')}{" "}{visible.length}{" "}{translate('diagnosis.fault-history.records-anomalies')}{" "}{anomalyCount}{" "}{translate('diagnosis.fault-history.records')}{" "}{failureCounts.size}{" "}{translate('diagnosis.fault-history.anomaly-types')}{primary && translate('diagnosis.fault-history.most-common', { primary: String(primary) })}</p>
    </>}
    {error !== undefined && <ReadError error={error} retry={() => void load()} />}
    {busy && <p role="status" className="text-sm text-foreground-muted">{translate('diagnosis.fault-history.loading-execution-records')}</p>}
    {!busy && error === undefined && !visible.length && <p className="text-sm text-foreground-muted">{translate('diagnosis.fault-history.no-matching-executions-in-the-loaded-records')}</p>}
    {!!visible.length && <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-background-secondary">
          <tr>{[translate('diagnosis.fault-history.tasks'), 'Agent', translate('diagnosis.fault-history.platform'), translate('diagnosis.fault-history.execution-anomaly'), translate('diagnosis.fault-history.timestamp')].map(title => <th className="px-3 py-2" key={title}>{title}</th>)}</tr>
        </thead>
        <tbody>
          {visible.map(item => <tr className="border-t border-border" key={item.executionId}>
            <td className="max-w-md whitespace-pre-wrap break-words px-3 py-2">
              <Link href={`/fault?${new URLSearchParams({ executionId: item.executionId })}`} className="text-primary hover:underline">
                {item.input || item.taskId || item.executionId}
              </Link>
            </td>
            <td className="px-3 py-2">{item.agentName ?? '—'}</td>
            <td className="px-3 py-2">{item.platform ?? '—'}</td>
            <td className="px-3 py-2">{item.failures?.[0]?.type ?? (hasFault(item) ? translate('diagnosis.fault-history.tool-call-errors') : '—')}</td>
            <td className="whitespace-nowrap px-3 py-2">{new Date(item.timestamp).toLocaleString(localeTag)}</td>
          </tr>)}
        </tbody>
      </table>
    </div>}
    {cursor && <Button size="sm" variant="outline" disabled={busy} onClick={() => void load(cursor)}>{translate('diagnosis.fault-history.load-more-executions')}</Button>}
  </div>;
}

function ExecutionHistory({ projectId, selector }: { projectId: string; selector: Selector }) {
  const { t: translate, localeTag } = useI18n();
  const [record, setRecord] = useState<ObservedExecution>();
  const [history, setHistory] = useState<DiagnosisConversation>();
  const [error, setError] = useState<unknown>();
  const [historyError, setHistoryError] = useState<unknown>();
  const [missing, setMissing] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setHistoryError(undefined);
    setMissing(false);
    async function load() {
      try {
        const execution = await api.detail(projectId, selector, controller.signal);
        if (controller.signal.aborted) return;
        if (!execution) {
          setMissing(true);
          return;
        }
        setRecord(execution);
        try {
          const conversation = await api.session(projectId, execution.executionId, controller.signal);
          if (!controller.signal.aborted) setHistory(conversation);
        } catch (failure) {
          if (!controller.signal.aborted) setHistoryError(failure);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure);
      }
    }
    void load();
    return () => controller.abort();
  }, [projectId, selector, reload]);

  const retry = () => setReload(value => value + 1);
  if (error !== undefined) return <ReadError error={error} retry={retry} />;
  if (missing) return <p role="alert" className="text-sm text-error">{translate('diagnosis.fault-history.no-such-execution-record-was-found-web-execution')}</p>;
  if (!record) return <p role="status" className="text-sm text-foreground-muted">{translate('diagnosis.fault-history.loading-execution-records')}</p>;
  return <div className="max-w-5xl space-y-4">
    <section className="space-y-2 rounded-md border border-border p-4 text-sm">
      <h2 className="break-all font-medium">{record.taskId ?? record.executionId}</h2>
      <p className="text-foreground-muted">{record.agentName ?? '—'} · {record.platform ?? '—'} · {new Date(record.timestamp).toLocaleString(localeTag)}</p>
      {record.traceId && <Link className="text-primary hover:underline" href={`/trace/${encodeURIComponent(record.traceId)}`}>{translate('diagnosis.fault-history.view-original-trace')}</Link>}
      {record.input && <p className="whitespace-pre-wrap break-words">{record.input}</p>}
      {record.output && <details><summary>{translate('diagnosis.fault-history.execution-results')}</summary><p className="whitespace-pre-wrap break-words">{record.output}</p></details>}
      {!!record.failures?.length && <ul className="list-inside list-disc">
        {record.failures.map((failure, index) => <li className="break-words" key={index}>{failure.type} · {failure.description}</li>)}
      </ul>}
      {!!record.toolCallErrorCount && <p>{translate('diagnosis.fault-history.tool-call-errors')}{" "}{record.toolCallErrorCount}{" "}{translate('diagnosis.fault-history.calls')}</p>}
    </section>
    <ExecutionEvidence projectId={projectId} executionId={record.executionId} traceId={record.traceId} />
    <section className="space-y-3 rounded-md border border-border p-4">
      <h2 className="font-medium">{translate('diagnosis.fault-history.diagnosis-history')}</h2>
      {historyError !== undefined ? <ReadError error={historyError} retry={retry} />
        : !history ? <p role="status" className="text-sm text-foreground-muted">{translate('diagnosis.fault-history.loading-diagnosis-history')}</p>
          : !history.messages.length ? <p className="text-sm text-foreground-muted">{translate('diagnosis.fault-history.no-saved-diagnosis-conversations')}</p>
            : <ol className="divide-y divide-border">
              {history.messages.map(message => <li className="py-3 text-sm" key={message.id}>
                <p className="text-foreground-muted">{message.role === 'user' ? translate('diagnosis.fault-history.user') : message.role === 'assistant' ? translate('diagnosis.fault-history.diagnosis-agent') : message.role}
                  {' · '}{new Date(message.createdAt).toLocaleString(localeTag)}</p>
                <p className="mt-1 whitespace-pre-wrap break-words">{message.content}</p>
              </li>)}
            </ol>}
      {history && historyError === undefined && <DiagnosisConversationForm
        projectId={projectId} executionId={record.executionId} traceId={record.traceId} sessionId={history.session?.id} onSaved={retry} />}
    </section>
  </div>;
}
