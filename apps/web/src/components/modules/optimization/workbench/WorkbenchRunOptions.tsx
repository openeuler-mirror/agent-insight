'use client';

import { useI18n } from '@/i18n/provider';
import { useState } from 'react';
import { insightSelectClass } from '@/components/shared/feedback/InsightReadState';
import { Input } from '@/components/shared/ui/input';
import type { BenchmarkAgentOptions, BenchmarkRuntimeDefinition } from '@/lib/api/modules/evaluation/benchmark';
import type { WorkbenchEvaluator } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { evaluatorField, evaluatorOptions, type EvaluatorAttemptOptions, type EvaluatorConfiguration,
  type EvaluatorExecutionConfiguration } from '@/lib/api/modules/evaluation/workbench-run-options';

export function WorkbenchAgentOptions({ definitions, saved }: { definitions: BenchmarkRuntimeDefinition[]; saved?: BenchmarkAgentOptions }) {
  const { t } = useI18n();
  const [runtimeKey, setRuntimeKey] = useState(saved?.runtimeKey ?? '');
  const current = definitions.find(item => item.runtimeKey === runtimeKey);
  return <div className="space-y-2 text-sm">
    <label className="block">{t('skillWorkbench.workbenchRunOptions.runtimeParameterTemplate')}<select className={insightSelectClass + ' ml-2'} name="runtimeDefinition" value={current?.runtimeKey ?? ''} onChange={event => setRuntimeKey(event.target.value)}>
        <option value="">{t('skillWorkbench.workbenchRunOptions.useExecutionTargetDefaults')}</option>
        {definitions.map(item => <option key={item.runtimeKey} value={item.runtimeKey}>{item.displayName}</option>)}
      </select>
    </label>
    {current && <label className="block space-y-1">{t('skillWorkbench.workbenchRunOptions.runtimeParametersJson')}<textarea key={current.definitionDigest} name="runtimeParameters" rows={5}
        className="block w-full rounded-md border border-border bg-background p-2 font-mono"
        defaultValue={JSON.stringify(saved?.definitionDigest === current.definitionDigest ? saved.values :
          current.configuration?.defaults ?? Object.fromEntries(current.parameters.flatMap(item =>
            item.default === undefined ? [] : [[item.key, item.default]])), null, 2)} required />
      {current.parameters.length > 0 && <span className="block text-foreground-muted">
        {current.parameters.map(item => `${item.key}（${item.label}${item.required ? t('skillWorkbench.workbenchRunOptions.required') : ''}）`).join('、')}
      </span>}
    </label>}
  </div>;
}

function Attempt({ prefix, value }: { prefix: string; value: EvaluatorAttemptOptions }) {
  const { t } = useI18n();
  return <div className="flex flex-wrap gap-2">
    <label>{t('skillWorkbench.workbenchRunOptions.timeoutPerEvaluationSeconds')}<Input type="number" name={prefix + '.timeout'} min={30} max={3600} step={1} required defaultValue={value.attemptTimeoutSeconds} /></label>
    <label>{t('skillWorkbench.workbenchRunOptions.retriesAfterFailure')}<Input type="number" name={prefix + '.retries'} min={0} max={3} step={1} required defaultValue={value.maxRetries} /></label>
  </div>;
}

function EvaluatorOverride({ evaluator, configured }: { evaluator: WorkbenchEvaluator; configured?: EvaluatorAttemptOptions }) {
  const { t } = useI18n();
  const [override, setOverride] = useState(Boolean(configured));
  if (!evaluator.executionDefaults) return null;
  return <div className="space-y-2 border-t border-border pt-2">
    <label className="flex gap-2">
      <input name={evaluatorField(evaluator.key, 'override')} type="checkbox" checked={override} onChange={event => setOverride(event.target.checked)} />
      {evaluator.key}{' ' + t('skillWorkbench.workbenchRunOptions.overrideTimeoutAndRetries')}</label>
    {override && <Attempt prefix={evaluatorField(evaluator.key, 'attempt')} value={configured ?? evaluator.executionDefaults} />}
  </div>;
}

export function WorkbenchEvaluatorOptions({ evaluators, configs, execution }: {
  evaluators: WorkbenchEvaluator[];
  configs?: EvaluatorConfiguration;
  execution?: EvaluatorExecutionConfiguration;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState(execution?.mode ?? 'system');
  const hasExecution = evaluators.some(item => item.executionDefaults);
  if (!hasExecution && !evaluators.some(item => Object.hasOwn(evaluatorOptions, item.key))) return null;
  return <details className="space-y-2 rounded-md border border-border p-3 text-sm">
    <summary className="cursor-pointer font-medium">{t('skillWorkbench.workbenchRunOptions.evaluatorParameters')}</summary>
    {evaluators.filter(item => Object.hasOwn(evaluatorOptions, item.key)).map(evaluator => <fieldset key={evaluator.key}
      className="grid gap-2 rounded-md border border-border p-2 sm:grid-cols-2">
      <legend>{evaluator.key}</legend>
      {Object.entries(evaluatorOptions[evaluator.key]).map(([key, option]) => {
        const name = evaluatorField(evaluator.key, key);
        const selected = configs?.[evaluator.key]?.[key] ?? option.defaultValue;
        return <label key={key} className="block space-y-1">{t(option.label)}
          {option.type === 'number' ? <Input name={name} type="number" min={0} max={100} step={option.integer ? 1 : 'any'} required defaultValue={Number(selected)} /> :
            <select className={insightSelectClass + ' ml-2'} name={name} defaultValue={String(selected)}>
              {option.type === 'boolean' ? <><option value="true">{t('skillWorkbench.workbenchRunOptions.yes')}</option><option value="false">{t('skillWorkbench.workbenchRunOptions.no')}</option></> :
                Object.entries(option.choices).map(([value, label]) => <option value={value} key={value}>{t(label)}</option>)}
            </select>}
        </label>;
      })}
    </fieldset>)}
    {hasExecution && <div className="space-y-2 pt-2">
      <label>{t('skillWorkbench.workbenchRunOptions.evaluatorExecutionPolicy')}<select className={insightSelectClass + ' ml-2'} name="evaluatorExecutionMode" value={mode} onChange={event =>
          setMode(event.target.value === 'uniform' ? 'uniform' : 'system')}>
          <option value="system">{t('skillWorkbench.workbenchRunOptions.useEvaluatorDefaults')}</option><option value="uniform">{t('skillWorkbench.workbenchRunOptions.sharedTimeoutAndRetryLimits')}</option>
        </select>
      </label>
      {mode === 'uniform' && <Attempt prefix="uniformAttempt" value={execution?.mode === 'uniform'
        ? execution.uniform : { attemptTimeoutSeconds: 600, maxRetries: 2 }} />}
      {evaluators.map(item => <EvaluatorOverride key={item.key} evaluator={item} configured={execution?.overrides[item.key]} />)}
    </div>}
  </details>;
}
