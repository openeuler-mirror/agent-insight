import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Input } from '@/components/shared/ui/input';
import { catalogParameterTypes, newCatalogParameter, newCatalogTool, readCatalogForm, serializeCatalogForm,
  type CatalogParameter, type CatalogTool } from '@/lib/modules/evaluation/tool-catalog-form';

const keyPrefix = 'evaluation.datasetToolCatalog.';
const control = 'mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm';

export function DatasetToolCatalog({ name, label, value }: { name: string; label: string; value: unknown }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => readCatalogForm(value));
  let serialized = '';
  let error = '';
  try {
    const outcome = serializeCatalogForm(draft);
    serialized = outcome === '' ? '' : JSON.stringify(outcome);
  } catch (failure) {
    serialized = '!';
    error = failure instanceof Error ? failure.message : 'unreadable';
  }

  function updateTool(id: string, patch: Partial<CatalogTool>) {
    setDraft(state => ({ ...state, tools: state.tools.map(tool => tool.id === id ? { ...tool, ...patch } : tool) }));
  }

  return <fieldset className="grid gap-2 rounded-md border border-border p-3 text-xs">
    <legend className="px-1">{label}</legend>
    <input name={name} type="hidden" value={serialized} />
    <p className="text-foreground-muted">{t(keyPrefix + 'help')}</p>
    {error && <p className="text-error" role="alert">{t(keyPrefix + error)} · WEB_DATASET_INVALID_TOOL_CATALOG</p>}
    {draft.error ? <button type="button" className="ai-btn-s w-fit"
      onClick={() => setDraft({ provided: true, tools: [] })}>{t(keyPrefix + 'reset')}</button> : <>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={draft.provided} onChange={event => setDraft(state => ({ ...state, provided: event.target.checked }))} />
        {t(keyPrefix + 'provided')}
      </label>
      {draft.provided && draft.tools.map(tool => <section key={tool.id} className="space-y-2 rounded-md border border-border p-2">
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1">{t('evaluation.datasetToolEditor.toolName')}
            <Input className="mt-1" value={tool.name} maxLength={200} required
              onChange={event => updateTool(tool.id, { name: event.target.value })} />
          </label>
          <button type="button" className="ai-btn-s" aria-label={t('evaluation.datasetToolEditor.removeTool')}
            onClick={() => setDraft(state => ({ ...state, tools: state.tools.filter(row => row.id !== tool.id) }))}><Trash2 size={14} /></button>
        </div>
        <label className="block">{t(keyPrefix + 'toolDescription')}
          <textarea className={control} rows={2} value={tool.description}
            onChange={event => updateTool(tool.id, { description: event.target.value })} />
        </label>
        {tool.schemaEditable ? <details>
          <summary className="cursor-pointer">{t(keyPrefix + 'parameters', { count: tool.parameters.length })}</summary>
          <div className="mt-2 space-y-2">
            {tool.parameters.map(parameter => {
              const editable = Boolean(parameter.original && typeof parameter.original === 'object' && !Array.isArray(parameter.original));
              const update = (patch: Partial<CatalogParameter>) => updateTool(tool.id, {
                parameters: tool.parameters.map(row => row.id === parameter.id ? { ...row, ...patch } : row),
              });
              return <div key={parameter.id} className="grid gap-2 border-b border-border pb-2">
                <div className="grid gap-2 sm:grid-cols-2">
                  <label>{t('evaluation.datasetToolEditor.argumentName')}
                    <Input className="mt-1" value={parameter.name} required onChange={event => update({ name: event.target.value })} />
                  </label>
                  <label>{t('evaluation.datasetToolEditor.argumentType')}
                    <ChoiceSelect label={t('evaluation.datasetToolEditor.argumentType')} className="mt-1 w-full" value={parameter.type} disabled={!editable}
                      onValueChange={nextValue => update({ type: nextValue })}>
                      <option value="">{t(keyPrefix + 'preserveType')}</option>
                      {catalogParameterTypes.map(type => <option key={type} value={type}>{t(keyPrefix + 'type.' + type)}</option>)}
                    </ChoiceSelect>
                  </label>
                </div>
                <label>{t(keyPrefix + 'parameterDescription')}
                  <Input className="mt-1" value={parameter.description} disabled={!editable}
                    onChange={event => update({ description: event.target.value })} />
                </label>
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={parameter.required} onChange={event => update({ required: event.target.checked })} />
                    {t(keyPrefix + 'required')}
                  </label>
                  <button type="button" className="ai-btn-s" onClick={() => updateTool(tool.id, {
                    parameters: tool.parameters.filter(row => row.id !== parameter.id),
                  })}>{t('evaluation.datasetToolEditor.removeArgument')}</button>
                </div>
              </div>;
            })}
            <button type="button" className="ai-btn-s inline-flex items-center gap-1"
              onClick={() => updateTool(tool.id, { parameters: [...tool.parameters, newCatalogParameter()] })}>
              <Plus size={14} />{t(keyPrefix + 'addParameter')}
            </button>
          </div>
        </details> : <p className="text-foreground-muted">{t(keyPrefix + 'preserveSchema')}</p>}
      </section>)}
      <button type="button" className="ai-btn-s inline-flex w-fit items-center gap-1"
        onClick={() => setDraft(state => ({ ...state, provided: true, tools: [...state.tools, newCatalogTool()] }))}>
        <Plus size={14} />{t(keyPrefix + 'addTool')}
      </button>
    </>}
  </fieldset>;
}
