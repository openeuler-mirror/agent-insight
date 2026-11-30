'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createModelConfigClient, type ModelPrice } from '@/lib/api/model-config';
import { errorMessage } from '@/lib/api/observation';

const api = createModelConfigClient();
const fields = (t: Translate) => ([
  ['inputTokenPrice', t('platform.modelPricingEditor.inputPrice')], ['outputTokenPrice', t('platform.modelPricingEditor.outputPrice')],
  ['cacheReadInputTokenPrice', t('platform.modelPricingEditor.cacheReadPrice')], ['cacheCreationInputTokenPrice', t('platform.modelPricingEditor.cacheWritePrice')],
  ['contextWindow', t('platform.modelConfiguration.contextWindowTokens')],
] as const);
const empty: ModelPrice = {
  key: '', inputTokenPrice: 0, outputTokenPrice: 0, cacheReadInputTokenPrice: null, cacheCreationInputTokenPrice: null, contextWindow: null,
};

export function ModelPricingEditor({ rows, suggestedModel, done, close }: {
  rows: ModelPrice[];
  suggestedModel?: string;
  done: () => void;
  close: () => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => {
    const initial = suggestedModel ? [...rows, { ...empty, key: suggestedModel }] : rows;
    return initial.map((price, id) => ({ id, price }));
  });
  const [nextId, setNextId] = useState(draft.length);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();

  async function save() {
    if (saving) return;
    const normalized = draft.map(({ price }) => ({ ...price, key: price.key.trim() }));
    const keys = normalized.map(price => price.key.toLowerCase());
    if (keys.some(key => !key || key.startsWith('_')) || new Set(keys).size !== keys.length) {
      setError(new Error(t('platform.modelPricingEditor.modelMatchingRulesMustBeUniqueAndNonempty')));
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await api.updatePricing(normalized);
      done();
    } catch (failure) {
      setError(failure);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="space-y-3 rounded-md border border-border p-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <fieldset disabled={saving} className="space-y-3">
        <legend className="sr-only">{t('platform.modelConfiguration.editCustomPricing')}</legend>
        {draft.map(({ price, id }) => {
          const update = (patch: Partial<ModelPrice>) => setDraft(previous =>
            previous.map(row => row.id === id ? { ...row, price: { ...row.price, ...patch } } : row));
          return (
            <div className="space-y-3 rounded-md border border-border p-3" key={id}>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <label className="space-y-1 text-sm">
                  <span>{t('platform.modelConfiguration.modelMatchingRule')}</span>
                  <Input value={price.key} required maxLength={200} onChange={event => update({ key: event.target.value })} />
                </label>
                {fields(t).map(([key, label], index) => (
                  <label key={key} className="space-y-1 text-sm">
                    <span>{label}</span>
                    <Input type="number" step={key === 'contextWindow' ? 1 : 'any'} min={key === 'contextWindow' ? 1 : 0}
                      required={index < 2} value={price[key] ?? ''} onChange={event => {
                        const value = event.target.valueAsNumber;
                        update({ [key]: Number.isFinite(value) ? value : null });
                      }} />
                  </label>
                ))}
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setDraft(previous => previous.filter(row => row.id !== id))}>{t('platform.modelPricingEditor.removeRule')}</Button>
            </div>
          );
        })}
        <Button type="button" variant="outline" onClick={() => {
          setDraft(previous => [...previous, { id: nextId, price: empty }]);
          setNextId(id => id + 1);
        }}>{t('platform.modelPricingEditor.addRule')}</Button>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{t('platform.modelPricingEditor.saveCustomPricing')}</Button>
        <Button type="button" variant="outline" disabled={saving} onClick={close}>{t('common.cancel')}</Button>
      </div>
      {error !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>}
    </form>
  );
}
