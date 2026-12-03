'use client';

import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api/observation';
import { operatorsForTraceColumn, traceClauseFromDraft, traceColumns, type TraceClause } from '@/lib/api/trace-clauses';
import type { TraceFilterOptions } from '@/lib/api/trace-operations';
import { useI18n } from '@/i18n/provider';

const selectStyle = 'h-8 w-full rounded-md border border-input bg-background px-2 text-xs';

export function TraceClauseEditor({ field, onAdd, options }: {
  field: typeof traceColumns[number]; onAdd: (clause: TraceClause) => void; options?: TraceFilterOptions;
}) {
  const { t, localeTag } = useI18n();
  const alternatives = useId();
  const [column, , type, nullable] = field;
  const operators = operatorsForTraceColumn(type, nullable);
  const [operator, setOperator] = useState(type === 'text' ? 'contains' : type === 'number' ? '>' : operators[0]);
  const [value, setValue] = useState(type === 'boolean' ? 'true' : '');
  const [picked, setPicked] = useState<string[]>([]);
  const [candidateQuery, setCandidateQuery] = useState('');
  const [error, setError] = useState<unknown>();
  const choices = column === 'framework' ? options?.frameworks
    : column === 'sourceKind' ? options?.sources : column === 'agentName' ? options?.agents : undefined;
  const usesCandidates = type === 'options' && Boolean(choices?.length);
  const needsValue = operator !== 'is null' && operator !== 'is not null';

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
          {choices?.filter(choice => choice.toLocaleLowerCase(localeTag).includes(candidateQuery.trim().toLocaleLowerCase(localeTag)))
            .map(choice => <label key={choice} className="flex items-center gap-2 break-all rounded px-2 py-1 text-xs hover:bg-background-secondary">
              <input type="checkbox" className="accent-primary" checked={picked.includes(choice)}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setPicked(previous => checked ? [...previous, choice] : previous.filter(item => item !== choice));
                }} />
              {choice}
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
        list={choices?.length ? alternatives : undefined}
        placeholder={type === 'array' || type === 'options' ? t('observation.trace-clause-editor.separate-values-with-commas') : undefined}
        onChange={event => setValue(event.target.value)} />)}
    {!usesCandidates && !!choices?.length && <datalist id={alternatives}>{choices.map(choice => <option key={choice} value={choice} />)}</datalist>}
    {error !== undefined && <p role="alert" className="break-words text-xs text-error">{errorMessage(error)}</p>}
    <Button type="submit" size="sm" className="h-8 text-xs" disabled={usesCandidates && needsValue && !picked.length && !value.trim()}>
      {t('observation.trace-clause-editor.add-condition')}
    </Button>
  </form>;
}
