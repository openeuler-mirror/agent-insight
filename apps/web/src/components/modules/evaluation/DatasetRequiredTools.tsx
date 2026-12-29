import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import type { RequiredTool, ToolArgumentType, ToolArgumentValue } from '@/lib/modules/evaluation/dataset-tool-expectations';

const control = 'mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm';
const argumentTypes = ['text', 'number', 'boolean', 'null', 'json'] as const;
type ArgumentRow = { id: string; key: string; value: ToolArgumentValue };
type ToolRow = { id: string; name: string; arguments: ArgumentRow[] };

function valueType(value: ToolArgumentValue): ToolArgumentType {
  if (value === null) return 'null';
  if (typeof value === 'object') return 'json';
  if (typeof value === 'string') return 'text';
  return typeof value === 'number' ? 'number' : 'boolean';
}

function ArgumentFields({ tool, argument, onRemove }: { tool: string; argument: ArgumentRow; onRemove: () => void }) {
  const { t } = useI18n();
  const initialType = valueType(argument.value);
  const [type, setType] = useState(initialType);
  const prefix = tool + ':' + argument.id;
  const initialValue = type === initialType ? (type === 'json' ? JSON.stringify(argument.value) : String(argument.value ?? '')) : '';
  return <div className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1.3fr)_auto]">
    <input type="hidden" name={tool + ':argument'} value={argument.id} />
    <label>{t('evaluation.datasetToolEditor.argumentName')}
      <Input className="mt-1" name={prefix + ':key'} defaultValue={argument.key} required />
    </label>
    <label>{t('evaluation.datasetToolEditor.argumentType')}
      <ChoiceSelect label={t('evaluation.datasetToolEditor.argumentType')} className="mt-1 w-full" name={prefix + ':type'} value={type}
        onValueChange={nextValue => setType(nextValue as ToolArgumentType)}>
        {argumentTypes.map(option => <option value={option} key={option}>{t('evaluation.datasetToolEditor.' + option)}</option>)}
      </ChoiceSelect>
    </label>
    <label>{t('evaluation.datasetToolEditor.argumentValue')}
      {type === 'null' ? <span className="mt-2 block text-foreground-muted">null</span> : type === 'boolean'
        ? <ChoiceSelect label={t('evaluation.datasetToolEditor.argumentValue')} key={type} className="mt-1 w-full" name={prefix + ':value'}
          defaultValue={initialValue || 'false'}>
          <option value="false">false</option><option value="true">true</option>
        </ChoiceSelect> : type === 'json'
          ? <textarea key={type} className={control + ' font-mono'} name={prefix + ':value'} defaultValue={initialValue} required rows={2} />
          : <Input key={type} className="mt-1" type={type} name={prefix + ':value'} defaultValue={initialValue}
            required={type === 'number'} step={type === 'number' ? 'any' : undefined} />}
    </label>
    <button className="ai-btn-s mt-4" type="button" onClick={onRemove} aria-label={t('evaluation.datasetToolEditor.removeArgument')}><Trash2 size={14} /></button>
  </div>;
}

export function DatasetRequiredTools({ turnId, initial }: { turnId: string; initial: RequiredTool[] }) {
  const { t } = useI18n();
  const [tools, setTools] = useState<ToolRow[]>(() => initial.map((tool, index) => ({
    id: 'saved-tool-' + index, name: tool.name,
    arguments: Object.entries(tool.arguments ?? {}).map(([key, value], index) => ({ id: 'saved-argument-' + index, key, value })),
  })));

  function updateArguments(id: string, update: (rows: ArgumentRow[]) => ArgumentRow[]) {
    setTools(rows => rows.map(row => row.id === id ? { ...row, arguments: update(row.arguments) } : row));
  }

  return <fieldset className="grid gap-2 rounded-md border border-border p-2.5 text-xs">
    <legend className="px-1">{t('evaluation.datasetParity.requiredTools')}</legend>
    {tools.map(tool => {
      const prefix = turnId + ':tool:' + tool.id;
      return <section className="space-y-2 border-b border-border pb-2" key={tool.id}>
        <input type="hidden" name={turnId + ':tool'} value={tool.id} />
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1">{t('evaluation.datasetToolEditor.toolName')}
            <Input className="mt-1" name={prefix + ':name'} defaultValue={tool.name} required maxLength={200} />
          </label>
          <button className="ai-btn-s" type="button" aria-label={t('evaluation.datasetToolEditor.removeTool')}
            onClick={() => setTools(rows => rows.filter(row => row.id !== tool.id))}><Trash2 size={14} /></button>
        </div>
        {tool.arguments.map(argument => <ArgumentFields key={argument.id} tool={prefix} argument={argument}
          onRemove={() => updateArguments(tool.id, rows => rows.filter(row => row.id !== argument.id))} />)}
        <button className="ai-btn-s inline-flex items-center gap-1" type="button"
          onClick={() => updateArguments(tool.id, rows => [...rows, { id: requestUuid(), key: '', value: '' }])}>
          <Plus size={13} />{t('evaluation.datasetToolEditor.addArgument')}
        </button>
      </section>;
    })}
    <button className="ai-btn-s inline-flex w-fit items-center gap-1" type="button" disabled={tools.length >= 30}
      onClick={() => setTools(rows => [...rows, { id: requestUuid(), name: '', arguments: [] }])}>
      <Plus size={13} />{t('evaluation.datasetToolEditor.addTool')}
    </button>
  </fieldset>;
}
