'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  operatorsForTraceColumn, parseTraceClauses, traceColumns, type TraceClauseDraft,
} from '@/lib/api/trace-clauses';
import { useI18n } from '@/i18n/provider';

const selectStyle = 'h-9 rounded-md border border-input bg-background px-2 text-sm';
type Row = TraceClauseDraft & { id: number };

function localTime(value: string) {
  const time = new Date(value);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function TraceClauseEditor({ initial, onChange }: { initial?: string; onChange: (rows: TraceClauseDraft[]) => void }) {
  const { t: translate } = useI18n();
  const [rows, setRows] = useState<Row[]>([]);
  const next = useRef(0);
  useEffect(() => {
    if (!initial) return;
    try {
      const parsed = parseTraceClauses(initial).map(({ column, operator, value }) => ({
        id: next.current++, column, operator,
        value: column === 'timestamp' && typeof value === 'string' ? localTime(value) :
          Array.isArray(value) ? value.join(',') : String(value ?? ''),
      }));
      setRows(parsed);
      onChange(parsed);
    } catch {}
  }, [initial, onChange]);

  function update(changed: Row[]) {
    setRows(changed);
    onChange(changed);
  }

  return <details open={rows.length > 0 || undefined} className="rounded-md border border-border p-3 text-sm">
    <summary className="cursor-pointer">{translate('observation.trace-clause-editor.advanced-filter')}{rows.length > 0 && translate('observation.trace-clause-editor.punctuation', { value: String(rows.length) })}</summary>
    <div className="mt-3 space-y-3">
      {rows.map(row => {
        const field = traceColumns.find(item => item[0] === row.column) ?? traceColumns[0];
        function replace(values: Partial<TraceClauseDraft>) {
          update(rows.map(item => item.id === row.id ? { ...item, ...values } : item));
        }
        return <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)_auto]" key={row.id}>
          <select className={selectStyle} aria-label={translate('observation.trace-clause-editor.filter-fields')} value={row.column} onChange={event => {
            const column = traceColumns.find(item => item[0] === event.target.value) ?? traceColumns[0];
            replace({ column: column[0], operator: operatorsForTraceColumn(column[2], column[3])[0],
              value: column[2] === 'boolean' ? 'true' : '' });
          }}>
            {traceColumns.map(([value, label]) => <option key={value} value={value}>{translate(label)}</option>)}
          </select>
          <select className={selectStyle} aria-label={translate('observation.trace-clause-editor.filter-operator')} value={row.operator} onChange={event => replace({ operator: event.target.value })}>
            {operatorsForTraceColumn(field[2], field[3]).map(value => <option key={value} value={value}>{value}</option>)}
          </select>
          <div>
            {row.operator !== 'is null' && row.operator !== 'is not null' && (field[2] === 'boolean'
              ? <select className={selectStyle} aria-label={translate('observation.trace-clause-editor.filter-boolean')} value={row.value} onChange={event => replace({ value: event.target.value })}>
                <option value="true">{translate('observation.trace-clause-editor.yes')}</option><option value="false">{translate('observation.trace-clause-editor.no')}</option>
              </select>
              : <Input aria-label={translate('observation.trace-clause-editor.filter-value')} type={field[2] === 'time' ? 'datetime-local' : field[2] === 'number' ? 'number' : 'text'}
                step={field[2] === 'number' ? 'any' : undefined} value={row.value}
                placeholder={field[2] === 'array' || field[2] === 'options' ? translate('observation.trace-clause-editor.separate-values-with-commas') : undefined}
                onChange={event => replace({ value: event.target.value })} />)}
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => update(rows.filter(item => item.id !== row.id))}>{translate('observation.trace-clause-editor.remove')}</Button>
        </div>;
      })}
      <Button type="button" variant="outline" size="sm"
        onClick={() => update([...rows, { id: next.current++, column: 'query', operator: 'contains', value: '' }])}>{translate('observation.trace-clause-editor.add-condition')}</Button>
      {rows.length > 1 && <p className="text-foreground-muted">{translate('observation.trace-clause-editor.records-must-match-all-conditions')}</p>}
    </div>
  </details>;
}
