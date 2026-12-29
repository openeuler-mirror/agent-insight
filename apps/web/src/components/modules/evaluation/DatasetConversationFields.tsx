'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { Plus } from 'lucide-react';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { readRequiredTools, type RequiredTool } from '@/lib/modules/evaluation/dataset-tool-expectations';
import { DatasetRequiredTools } from './DatasetRequiredTools';

export interface ConversationTurn {
  id: string;
  input: string;
  expectedOutput: string;
  expectation?: Record<string, unknown>;
}

export function newConversationTurn(input = '', expectedOutput = ''): ConversationTurn {
  return { id: requestUuid(), input, expectedOutput, expectation: { outputMatch: 'contains' } };
}

function stringValue(value: unknown) { return typeof value === 'string' ? value : ''; }
const control = 'mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm';

function simplifyTurn(turn: ConversationTurn): ConversationTurn {
  const rules = turn.expectation;
  return {
    ...turn,
    expectedOutput: typeof rules?.contains === 'string' ? rules.contains : turn.expectedOutput,
    expectation: { outputMatch: 'contains', expectedSkill: rules?.expectedSkill,
      requiredTools: rules?.requiredTools ?? [], forbiddenTools: rules?.forbiddenTools ?? [],
      toolOrder: [], fields: [], blocking: true },
  };
}

export function conversationFromForm(turns: ConversationTurn[], form: FormData): ConversationTurn[] {
  return turns.map(turn => {
    const input = String(form.get(turn.id + ':input') ?? '');
    if (!input.trim()) throw new Error('Input required');
    const expectedOutput = String(form.get(turn.id + ':output') ?? '');
    const expectation = { ...turn.expectation };
    const match = form.get(turn.id + ':match');
    if (match === 'exact' || match === 'contains') expectation.outputMatch = match;
    else if (match === '') delete expectation.outputMatch;
    const skill = String(form.get(turn.id + ':skill') ?? '').trim();
    if (skill) expectation.expectedSkill = skill;
    else delete expectation.expectedSkill;
    expectation.requiredTools = readRequiredTools(form, turn.id);
    expectation.forbiddenTools = String(form.get(turn.id + ':forbidden') ?? '').split(/[,，]/).map(value => value.trim()).filter(Boolean);
    return { id: turn.id, input, expectedOutput, expectation };
  });
}

export function DatasetConversationFields({ turns, onChange }: { turns: ConversationTurn[]; onChange: (turns: ConversationTurn[]) => void }) {
  const { t } = useI18n();
  return <div className="grid gap-4" aria-label={t('evaluation.datasetParity.conversation')}>
    <p className="text-xs text-foreground-muted">{t('evaluation.datasetParity.conversationHint')}</p>
    {turns.map((turn, index) => {
      const expected = turn.expectation;
      const legacy = expected?.contains !== undefined || Boolean(expected?.pattern || expected?.state ||
        (Array.isArray(expected?.toolOrder) && expected.toolOrder.length) || (Array.isArray(expected?.fields) && expected.fields.length));
      return <section key={turn.id} className="grid gap-3 rounded-md border border-border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-sm">{t('evaluation.datasetParity.turnNumber', { number: index + 1 })}</strong>
          <div className="flex gap-2">
            {index > 0 && <button type="button" className="ai-btn-s" onClick={() => {
              const next = [...turns];
              [next[index - 1], next[index]] = [next[index], next[index - 1]];
              onChange(next);
            }}>{t('evaluation.datasetParity.moveTurnUp')}</button>}
            {turns.length > 1 && <button type="button" className="ai-btn-s" onClick={() => onChange(turns.filter(value => value.id !== turn.id))}>
              {t('evaluation.datasetParity.removeTurn')}
            </button>}
          </div>
        </div>
        <label className="block text-xs">{t('evaluation.datasetWorkspace.input')} *
          <textarea name={turn.id + ':input'} className={control} value={turn.input} maxLength={20000} rows={2} required
            onChange={event => onChange(turns.map(item => item.id === turn.id ? { ...item, input: event.target.value } : item))} />
        </label>
        <label className="block text-xs">{t('evaluation.datasetWorkspace.referenceOutput')}
          <textarea name={turn.id + ':output'} className={control} value={turn.expectedOutput} maxLength={20000} rows={2}
            onChange={event => onChange(turns.map(item => item.id === turn.id ? { ...item, expectedOutput: event.target.value } : item))} />
        </label>
        {legacy ? <div className="grid gap-2 rounded border border-border p-3 text-xs">
          <p>{t('evaluation.datasetParity.legacyConversionHelp')}</p>
          <details>
            <summary className="cursor-pointer">{t('evaluation.datasetParity.legacyRules')}</summary>
            <pre className="m-2 whitespace-pre-wrap break-words">{JSON.stringify(expected, null, 2)}</pre>
          </details>
          <button type="button" className="ai-btn-s w-fit"
            onClick={() => onChange(turns.map(item => item.id === turn.id ? simplifyTurn(item) : item))}>
            {t('evaluation.datasetParity.simplifyLegacyRules')}
          </button>
        </div> : <label className="block text-xs">{t('evaluation.datasetParity.outputMatch')}
          <ChoiceSelect label={t('evaluation.datasetParity.outputMatch')} className="mt-1 w-full" name={turn.id + ':match'}
            value={stringValue(expected?.outputMatch)}
            onValueChange={match => {
              if (match === 'exact' || match === 'contains') {
                onChange(turns.map(item => item.id === turn.id ? { ...item, expectation: { ...expected, outputMatch: match } } : item));
              }
            }}>
            {!expected?.outputMatch && <option value="">{t('evaluation.datasetParity.historicalOutputMatch')}</option>}
            <option value="exact">{t('evaluation.datasetParity.exactMatch')}</option>
            <option value="contains">{t('evaluation.datasetParity.containsMatch')}</option>
          </ChoiceSelect>
        </label>}
        <p className="text-xs text-foreground-muted">{t('evaluation.datasetParity.outputMatchHelp')}</p>
        <label className="block text-xs">{t('evaluation.datasetParity.expectedSkill')}
          <Input name={turn.id + ':skill'} maxLength={200} defaultValue={stringValue(expected?.expectedSkill)} />
        </label>
        <DatasetRequiredTools turnId={turn.id} initial={Array.isArray(expected?.requiredTools) ? expected.requiredTools as RequiredTool[] : []} />
        <label className="block text-xs">{t('evaluation.datasetParity.forbiddenTools')}
          <Input name={turn.id + ':forbidden'} defaultValue={Array.isArray(expected?.forbiddenTools) ? expected.forbiddenTools.join(', ') : ''} />
        </label>
      </section>;
    })}
    <button type="button" className="ai-btn-s inline-flex w-fit items-center gap-1.5" disabled={turns.length >= 20}
      onClick={() => onChange([...turns, newConversationTurn()])}><Plus size={13} aria-hidden />{t('evaluation.datasetParity.addTurn')}</button>
  </div>;
}
