'use client';

import { useEffect, useState } from 'react';
import { useDiagnosisProject } from '@/lib/modules/diagnosis/project-context';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { Pagination } from '@/components/modules/diagnosis/pagination';
import { apiFetch } from '@/lib/modules/diagnosis/presentation-client';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';

type Trace = { upload_id: string; query?: string; label?: string; agentName?: string; timestamp?: string };
type Page = { records: Trace[]; total?: number; hasMore?: boolean };
const fields = [
  { key: 'ownership', label: '归属', options: [['', '全部'], ['user', '用户'], ['system', '系统']] },
  { key: 'anomaly', label: '异常状态', options: [['', '全部'], ['abnormal', '有异常信号'], ['unknown', '暂无信号']] },
  { key: 'time', label: '执行时间', options: [['', '不限'], ['24h', '过去 24 小时'], ['7d', '过去 7 天'], ['30d', '过去 30 天']] },
  { key: 'diagnosis', label: '诊断状态', options: [['', '全部'], ['unreviewed', '尚未诊断']] },
];
const pageSize = 10;

export function TracePicker({ agent, subagents, value, onSelect }: { agent: string; subagents: boolean; value: string; onSelect: (id: string) => void }) {
  const ui = useDiagnosisText();
  const projectId = useDiagnosisProject();
  const [filters, setFilters] = useState<Record<string, string>>({ agentName: agent });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [choices, setChoices] = useState<{ agents: string[]; skills: string[] }>({ agents: [], skills: [] });

  useEffect(() => {
    const controller = new AbortController();
    async function values(url: string) {
      const response = await apiFetch(url, { signal: controller.signal });
      return response.ok ? await response.json() : [];
    }
    void Promise.all([
      values(`/v1/projects/${projectId}/observation/observation-data?facet=values&column=agentName`),
      values(`/v1/projects/${projectId}/observation/observation-data?facet=skills`),
    ]).then(([agents, skills]) => {
      if (controller.signal.aborted) return;
      setChoices({
        agents: Array.isArray(agents) ? agents.map(row => row.value).filter(Boolean) : [],
        skills: Array.isArray(skills) ? [...new Set<string>(skills.map(row => row.name).filter(Boolean))] : [],
      });
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ fields: 'light', paginated: '1', databasePagination: '1', includeEvaluations: '0', skipAutoEvalReady: '1', page: String(page), pageSize: String(pageSize) });
        if (subagents) params.set('onlySubagents', '1');
        for (const [key, value] of Object.entries(filters)) {
          if (value.trim()) params.set(key, value.trim());
        }
        const response = await apiFetch(`/v1/projects/${projectId}/observation/observation-data?` + params, { signal: controller.signal });
        const pageData = await response.json();
        if (!response.ok) throw new Error(pageData.error || ui("diagnosis.workbench.3fee233f61"));
        if (!controller.signal.aborted) setData(pageData);
      } catch (error) {
        if (!controller.signal.aborted) setError((error as Error).message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [filters, page, subagents]);

  const total = data?.total ?? ((page - 1) * pageSize + (data?.records.length ?? 0) + (data?.hasMore ? 1 : 0));

  function filter(key: string, value: string) {
    setFilters(previous => ({ ...previous, [key]: value }));
    setPage(1);
  }

  return <fieldset className="space-y-3" aria-label={ui("diagnosis.workbench.a383690007")}>
    <legend className="mb-2 font-medium">{ui.label(subagents ? ui("diagnosis.workbench.ec84151368") : ui("diagnosis.workbench.a383690007"))}</legend>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <label className="grid gap-1">{ui("diagnosis.workbench.c1b2c7de52")}<Input value={filters.query ?? ''} onChange={event => filter('query', event.target.value)} />
      </label>
      {[{ key: 'agentName', label: ui('common.agent'), values: choices.agents }, { key: 'skill', label: 'Skill', values: choices.skills }].map(({ key, label, values }) =>
        <label className="grid gap-1" key={key}>{ui.label(label)}
          <Input value={filters[key] ?? ''} list={'diagnosis-picker-' + key} onChange={event => filter(key, event.target.value)} />
          <datalist id={'diagnosis-picker-' + key}>{values.map(value => <option value={value} key={value} />)}</datalist>
        </label>)}
      {fields.map(({ key, label, options }) => <label className="grid gap-1" key={key}>{ui.label(label)}
        <select className="h-9 rounded-md border border-card-border bg-card px-2" value={filters[key] ?? ''} onChange={event => filter(key, event.target.value)}>
          {options.map(([key, title]) => <option value={key} key={key}>{ui.label(title)}</option>)}
        </select>
      </label>)}
    </div>
    {error ? <p role="alert" className="text-error">{ui.label(error)}</p> : loading ? <p role="status">{ui("diagnosis.workbench.902c64c0cc")}</p> :
      !data?.records.length ? <p>{ui("diagnosis.workbench.91d95c824a")}</p> : <>
        <ul className="divide-y divide-card-border rounded-md border border-card-border">
          {data.records.map(trace => <li key={trace.upload_id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="min-w-0">
              <p className="truncate" title={ui.label(trace.label || trace.query)}>{ui.label(trace.label || trace.query || trace.upload_id)}</p>
              <p className="truncate text-xs text-foreground-muted">{ui.label([trace.agentName, trace.timestamp && new Date(trace.timestamp).toLocaleString(), trace.upload_id].filter(Boolean).join(' · '))}</p>
            </div>
            <Button type="button" size="sm" variant="outline" aria-pressed={value === trace.upload_id}
              onClick={() => onSelect(trace.upload_id)}>{ui.label(value === trace.upload_id ? ui("diagnosis.workbench.743aaf951e") : ui("diagnosis.workbench.3c897199c3"))}</Button>
          </li>)}
        </ul>
        {total > pageSize && <Pagination page={page} pageSize={pageSize} total={total}
          summary={(start, end, count) => data.total === undefined ? ui("diagnosis.workbench.ef222b706e",{value0:(start),value1:(end)}) : ui("diagnosis.workbench.afacb5a6fd",{value0:(start),value1:(end),value2:(count)})} onPageChange={setPage} />}
      </>}
  </fieldset>;
}
