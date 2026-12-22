'use client';

import { useCallback, useState, type FormEvent } from 'react';
import { useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { operatorsForTraceColumn, traceClauseFromDraft, traceColumns, type TraceClause } from '@/lib/api/modules/observation/trace-clauses';
import { createTraceOperations, isTraceFacetColumn, type TraceFacetColumn, type TraceFilterOptions } from '@/lib/api/modules/observation/trace-operations';
import { useI18n } from '@/i18n/provider';

const selectStyle = 'h-8 w-full rounded-md border border-input bg-background px-2 text-xs';
const api = createTraceOperations();

export function useTraceFacetValues(projectId: string, column?: TraceFacetColumn) {
  const [revision, setRevision] = useState(0);
  const read = useCallback((signal: AbortSignal) => api.facetValues(projectId, column!, signal), [projectId, column, revision]);
  return { result: useInsightRead(read, column !== undefined), retry: () => setRevision(value => value + 1) };
}

export function TraceFacetReadState({ result, retry }: ReturnType<typeof useTraceFacetValues>) {
  const { t } = useI18n();
  if (!result) return <p role="status" className="text-xs text-foreground-muted">{t('traceFilter.loadingCandidates')}</p>;
  if (result.error !== undefined) return <div className="space-y-1 text-xs">
    <p role="alert" className="break-words text-error">{errorMessage(result.error)}</p>
    <Button type="button" size="sm" variant="outline" onClick={retry}>{t('tracePage.retry')}</Button>
  </div>;
  return null;
}

export function TraceClauseEditor({ projectId, field, onAdd, options }: {
  projectId: string; field: typeof traceColumns[number]; onAdd: (clause: TraceClause) => void; options?: TraceFilterOptions;
}) {
  const { t, localeTag } = useI18n();
  const [column, , type, nullable] = field;
  const operators = operatorsForTraceColumn(type, nullable);
  const [operator, setOperator] = useState(type === 'text' ? 'contains' : type === 'number' ? '>' : operators[0]);
  const [value, setValue] = useState(type === 'boolean' ? 'true' : '');
  const [picked, setPicked] = useState<string[]>([]);
  const [candidateQuery, setCandidateQuery] = useState('');
  const [error, setError] = useState<unknown>();
  const needsValue = operator !== 'is null' && operator !== 'is not null';
  const facetColumn = needsValue && isTraceFacetColumn(column) ? column : undefined;
  const facet = useTraceFacetValues(projectId, facetColumn);
  const fallback = column === 'framework' ? options?.frameworks
    : column === 'sourceKind' ? options?.sources : column === 'agentName' ? options?.agents : undefined;
  const choices: { value: string; count?: number }[] = facet.result?.data ?? fallback?.map(value => ({ value })) ?? [];
  const usesCandidates = (type === 'options' || type === 'array') && Boolean(choices.length);
  const matches = (candidate: string, input: string) =>
    candidate.toLocaleLowerCase(localeTag).includes(input.trim().toLocaleLowerCase(localeTag));

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const values = usesCandidates ? [...picked, ...value.split(',').map(item => item.trim())] : value;
      onAdd(traceClauseFromDraft({ column, operator, value: values }));
      setError(undefined);
      if (type !== 'boolean') setValue('');
      setPicked([]);
      setCandidateQuery('');
    } catch (failure) {
      setError(failure);
    }
  }

  return <form onSubmit={add} className="grid gap-2">
    <select className={selectStyle} aria-label={t('observation.trace-clause-editor.filter-operator')} value={operator}
      onChange={event => { setOperator(event.target.value); setError(undefined); }}>
      {operators.map(id => <option key={id} value={id}>{t('traceFilter.operator.' + id)}</option>)}
    </select>
    {needsValue && (type === 'boolean'
      ? <select className={selectStyle} aria-label={t('observation.trace-clause-editor.filter-boolean')} value={value}
        onChange={event => setValue(event.target.value)}>
        <option value="true">{t('observation.trace-clause-editor.yes')}</option>
        <option value="false">{t('observation.trace-clause-editor.no')}</option>
      </select>
      : usesCandidates ? <fieldset className="min-w-0 space-y-1">
        <legend className="sr-only">{t('observation.trace-clause-editor.filter-value')}</legend>
        <Input aria-label={t('observation.trace-clause-editor.search-candidates')}
          placeholder={t('observation.trace-clause-editor.search-candidates')} value={candidateQuery}
          onChange={event => setCandidateQuery(event.target.value)} />
        <div className="max-h-40 space-y-0.5 overflow-auto overscroll-contain">
          {choices.filter(choice => matches(choice.value, candidateQuery))
            .map(choice => <label key={choice.value} className="flex items-center gap-2 break-all rounded px-2 py-1 text-xs hover:bg-background-secondary">
              <input type="checkbox" className="accent-primary" checked={picked.includes(choice.value)}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setPicked(previous => checked ? [...previous, choice.value] : previous.filter(item => item !== choice.value));
                }} />
              <span className="min-w-0 flex-1">{choice.value}</span>
              {choice.count !== undefined && <span className="shrink-0 tabular-nums text-foreground-muted">{choice.count.toLocaleString(localeTag)}</span>}
            </label>)}
        </div>
        <label className="block space-y-1 text-xs text-foreground-muted">
          {t('observation.trace-clause-editor.manual-value')}
          <Input placeholder={t('observation.trace-clause-editor.separate-values-with-commas')} value={value}
            onChange={event => setValue(event.target.value)} />
        </label>
      </fieldset>
      : <Input aria-label={t('observation.trace-clause-editor.filter-value')} type={type === 'time' ? 'datetime-local'
        : type === 'number' ? 'number' : 'text'} step={type === 'number' ? 'any' : undefined} value={value}
        placeholder={type === 'array' || type === 'options' ? t('observation.trace-clause-editor.separate-values-with-commas') : undefined}
        onChange={event => setValue(event.target.value)} />)}
    {needsValue && type === 'text' && choices.length > 0 && <ul className="max-h-40 overflow-auto">
      {choices.filter(choice => matches(choice.value, value)).slice(0, 8).map(choice => <li key={choice.value}>
        <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-background-secondary"
          onClick={() => setValue(choice.value)}>
          <span className="min-w-0 flex-1 break-words">{choice.value}</span>
          {choice.count !== undefined && <span className="shrink-0 tabular-nums text-foreground-muted">{choice.count.toLocaleString(localeTag)}</span>}
        </button>
      </li>)}
    </ul>}
    {facetColumn && <TraceFacetReadState {...facet} />}
    {error !== undefined && <p role="alert" className="break-words text-xs text-error">{errorMessage(error)}</p>}
    <Button type="submit" size="sm" className="h-8 text-xs" disabled={usesCandidates && needsValue && !picked.length && !value.trim()}>
      {t('observation.trace-clause-editor.add-condition')}
    </Button>
  </form>;
}
