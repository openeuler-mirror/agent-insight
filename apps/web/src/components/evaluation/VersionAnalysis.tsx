'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { reportClientUsage } from '@/lib/api/client-usage';
import { errorMessage } from '@/lib/api/observation';
import { downloadBlob } from '@/lib/client/download-blob';
import { Input } from '@/components/ui/input';
import { createEvaluationInsightsApi, type VersionCompare, type VersionFilters } from '@/lib/api/evaluation-insights';
import { formatMetric, InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';
import { useI18n } from '@/i18n/provider';

const api = createEvaluationInsightsApi();
const windowLengths: Record<string, number> = { '1h': 3_600_000, '1d': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 };
const percentage = (value: number | null, localeTag = 'zh-CN') => value === null ? '—' : formatMetric(value * 100, '%', localeTag);

function TraceDetails({ projectId, tagId, filters }: { projectId: string; tagId: string; filters: VersionFilters }) {
  const { t, localeTag } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.versionTraces(projectId, tagId, filters, signal), [projectId, tagId, filters]);
  const result = useInsightRead(read);
  const data = result?.data;
  return (
    <section className="mt-5 space-y-2">
      <h2 className="font-semibold">{data ? data.tag.name + t('evaluation.versionAnalysis.traceDetails') : t('evaluation.versionAnalysis.traceDetails2')}</h2>
      <InsightReadState state={result} loading={t('evaluation.versionAnalysis.loadingTracesForThisVersion')} />
      {data && <p className="text-sm text-foreground-muted">{t('evaluation.versionAnalysis.showingOfTraces', { length: data.traces.length, total: data.total })}</p>}
      {data && data.traces.length > 0 && (
        <ul className="space-y-2">
          {data.traces.map(row => (
            <li key={row.id} className="rounded-md border border-border p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <strong className="break-words">{row.query || t('evaluation.versionAnalysis.noInputSummary')}</strong>
                <span className="text-foreground-muted">{new Date(row.timestamp).toLocaleString(localeTag)}</span>
              </div>
              <p className="mt-1 text-foreground-muted">
                {t('evaluation.versionAnalysis.taskCompletionTokensLatencyCost', { value1: row.traceStatus === 'success' ? t('evaluation.versionAnalysis.completed') : t('evaluation.versionAnalysis.inProgress'), value2: formatMetric(row.taskCompletionScore, undefined, localeTag), value3: ' ', value4: formatMetric(row.tokens, undefined, localeTag), value5: formatMetric(row.latencySec, t('evaluation.versionAnalysis.s'), localeTag), value6: formatMetric(row.cost, ' USD', localeTag) })}
              </p>
              {row.finalResult && <details className="mt-1">
                <summary className="cursor-pointer text-primary">{t('evaluation.versionAnalysis.viewOutput')}</summary>
                <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all">{row.finalResult}</pre>
              </details>}
              {row.traceId && <Link className="mt-1 inline-block text-primary hover:underline" href={'/trace/' + encodeURIComponent(row.traceId)}>{t('evaluation.versionAnalysis.viewTrace')}</Link>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function VersionTable({ data, selection, onSelect }: { data: VersionCompare; selection: string; onSelect: (tagId: string) => void }) {
  const { t, localeTag } = useI18n();
  return (
    <>
      <p className="mb-3 text-sm text-foreground-muted">{t('evaluation.versionAnalysis.versionsTraces', { versionTagCount: data.summary.versionTagCount, traceCount: data.summary.traceCount })}</p>
      {data.versions.length ? (
        <div className="overflow-auto rounded-md border border-border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-background-secondary"><tr>
              {[t('common.version'), t('evaluation.versionAnalysis.traces'), t('evaluation.versionAnalysis.averageTaskCompletion'), t('evaluation.versionAnalysis.scoreCoverage'), t('evaluation.versionAnalysis.runSuccessRate'), t('evaluation.versionAnalysis.averageTokens'), t('evaluation.versionAnalysis.p95Latency'), t('evaluation.versionAnalysis.averageCost')].map(label =>
                <th key={label} scope="col" className="p-2">{label}</th>,
              )}
            </tr></thead>
            <tbody>
              {data.versions.map(item => (
                <tr key={item.tag.id} className="border-t border-border tabular-nums">
                  <th scope="row" className="p-2 font-medium">
                    <Button variant={selection === item.tag.id ? 'default' : 'outline'} size="sm"
                      onClick={() => onSelect(item.tag.id)} aria-pressed={selection === item.tag.id}>{item.tag.name}</Button>
                  </th>
                  <td className="p-2">{item.traceCount}</td><td className="p-2">{formatMetric(item.taskCompletionScoreAvg, undefined, localeTag)}</td>
                  <td className="p-2">{percentage(item.taskCompletionScoreCoverage, localeTag)}</td><td className="p-2">{percentage(item.runSuccessRate, localeTag)}</td>
                  <td className="p-2">{formatMetric(item.avgTokens, undefined, localeTag)}</td><td className="p-2">{formatMetric(item.p95LatencySec, t('evaluation.versionAnalysis.s'), localeTag)}</td>
                  <td className="p-2">{formatMetric(item.avgCost, ' USD', localeTag)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-foreground-muted">{t('evaluation.versionAnalysis.noTraceVersionsMatchTheseFilters')}</p>}
    </>
  );
}

function Comparison({ projectId, baseFilters, requested }: { projectId: string; baseFilters: VersionFilters; requested: boolean }) {
  const { t } = useI18n();
  const [questionKey, setQuestionKey] = useState('');
  const [selected, setSelected] = useState('');
  const [filters, setFilters] = useState<VersionFilters>(baseFilters);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>();
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);

  const readBase = useCallback((signal: AbortSignal) => api.compareVersions(projectId, baseFilters, signal), [projectId, baseFilters]);
  const base = useInsightRead(readBase);
  const reported = useRef(false);
  useEffect(() => {
    if (requested && base?.data && !reported.current) {
      reported.current = true;
      reportClientUsage('version-analysis', 'version.compare');
    }
  }, [requested, base]);
  const readFiltered = useCallback((signal: AbortSignal) => api.compareVersions(projectId, filters, signal), [projectId, filters]);
  const filtered = useInsightRead(readFiltered, !!questionKey);
  const result = questionKey ? filtered : base;
  const data = result?.data;
  const tagId = data?.versions.some(version => version.tag.id === selected) ? selected : '';
  const appliedFilters = questionKey ? filters : baseFilters;

  async function exportData() {
    if (!data || exportRequest.current) return;
    const controller = exportRequest.current = new AbortController();
    setExporting(true); setExportError(undefined);
    try {
      const selectedVersionDetails = tagId
        ? await api.versionTraces(projectId, tagId, appliedFilters, controller.signal) : null;
      if (controller.signal.aborted) return;
      const exportedAt = new Date().toISOString();
      const report = {
        exportedAt, filters: appliedFilters, versions: data.versions, questions: data.questions,
        selectedVersion: tagId || null, selectedVersionDetails,
      };
      downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
        `version-analysis-${exportedAt.replace(/[:.]/g, '-')}.json`);
    } catch (failure) {
      if (!controller.signal.aborted) setExportError(failure);
    } finally {
      exportRequest.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  }


  return (
    <>
      {!!base?.data?.questions.length && (
        <label className="mb-4 grid max-w-md gap-1 text-sm">{t('evaluation.versionAnalysis.taskInput')}
          <select className={insightSelectClass} value={questionKey} onChange={event => {
            const key = event.target.value;
            setQuestionKey(key);
            setSelected('');
            setFilters({ ...baseFilters, questionKey: key });
          }}>
            <option value="">{t('evaluation.versionAnalysis.allTaskInputs')}</option>
            {base.data.questions.map(item => <option key={item.key} value={item.key}>{t('evaluation.versionAnalysis.message145', { label: item.label, traceCount: item.traceCount })}</option>)}
          </select>
        </label>
      )}
      <InsightReadState state={result} loading={t('evaluation.versionAnalysis.comparingVersions')} />
      {data && <Button type="button" size="sm" variant="outline" className="mb-3" disabled={exporting || !data.versions.length}
        onClick={() => void exportData()}>{exporting ? t('evaluation.versionAnalysis.exporting') : t('evaluation.versionAnalysis.exportAnalysisJson')}</Button>}
      {exportError !== undefined && <p role="alert" className="mb-3 text-sm text-error">{errorMessage(exportError)}</p>}
      {data && <VersionTable data={data} selection={tagId} onSelect={setSelected} />}
      {tagId && <TraceDetails projectId={projectId} tagId={tagId} filters={appliedFilters} />}
    </>
  );
}

export function VersionAnalysis({ projectId, agent, framework }: { projectId: string; agent?: string; framework?: string }) {
  const { t } = useI18n();
  const [baseFilters, setBaseFilters] = useState<VersionFilters>(() => {
    const now = Date.now();
    return { agent, framework, from: new Date(now - windowLengths['7d']).toISOString(), to: new Date(now).toISOString() };
  });
  const [revision, setRevision] = useState(0);
  const readAgents = useCallback((signal: AbortSignal) => api.qualityOptions(projectId, signal), [projectId]);
  const options = useInsightRead(readAgents);
  const platforms = [...new Set(options?.data?.agents.flatMap(agent => agent.platform ? [agent.platform] : []) ?? [])];

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const interval = windowLengths[String(form.get('window'))];
    const now = Date.now();
    setBaseFilters({
      agent: String(form.get('agent')).trim(),
      framework: String(form.get('framework')).trim(),
      ...(interval ? { from: new Date(now - interval).toISOString(), to: new Date(now).toISOString() } : {}),
    });
    setRevision(value => value + 1);
  }

  return (
    <>
      <PageHeader title={t('evaluation.versionAnalysis.versionAnalysis')} description={t('evaluation.versionAnalysis.compareTaskCompletionAndRunCosts')} />
      <form onSubmit={apply} className="mb-5 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">Agent
          <Input name="agent" defaultValue={agent} list="analysis-agents" placeholder={t('evaluation.versionAnalysis.allAgents')} maxLength={256} />
        </label>
        <datalist id="analysis-agents">{options?.data?.agents.map(agent => <option key={agent.name} value={agent.name} />)}</datalist>
        <label className="grid gap-1 text-sm">{t('evaluation.versionAnalysis.platform')}
          <Input name="framework" defaultValue={framework} list="analysis-platforms" placeholder={t('evaluation.versionAnalysis.allPlatforms')} maxLength={256} />
        </label>
        <datalist id="analysis-platforms">{platforms.map(platform => <option key={platform} value={platform} />)}</datalist>
        <label className="grid gap-1 text-sm">{t('evaluation.versionAnalysis.timeRange')}
          <select name="window" className={insightSelectClass} defaultValue="7d">
            <option value="1h">{t('evaluation.versionAnalysis.lastHour')}</option><option value="1d">{t('evaluation.versionAnalysis.lastHours')}</option><option value="7d">{t('evaluation.versionAnalysis.lastDays')}</option>
            <option value="30d">{t('evaluation.versionAnalysis.lastDays2')}</option><option value="all">{t('common.allTime')}</option>
          </select>
        </label>
        <Button type="submit" size="sm">{t('evaluation.versionAnalysis.compareVersions')}</Button>
      </form>
      <Comparison key={revision} projectId={projectId} baseFilters={baseFilters} requested={revision > 0} />
    </>
  );
}
