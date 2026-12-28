import { useId, type ComponentProps, type ReactNode } from 'react';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { ExperimentChoiceField } from './ExperimentChoiceField';

type Choice = Omit<ComponentProps<typeof ExperimentChoiceField>, 'label'>;

export function ExperimentExecutionFields({ client, model, concurrency, maxConcurrency, onConcurrency,
  timeout, onTimeout, timeoutLabel, minTimeout = 30, maxTimeout, taskTimeout, placeholder, showTaskValue, hint, timeoutError }: {
  client: Choice; model: Choice;
  concurrency: number; maxConcurrency: number; onConcurrency(value: number): void;
  timeout: string | number; onTimeout(value: string): void; timeoutLabel: string; minTimeout?: number; maxTimeout: number;
  taskTimeout?: boolean; placeholder?: string; showTaskValue?: boolean; hint?: ReactNode; timeoutError?: string;
}) {
  const { t } = useI18n();
  const hintId = useId();
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
    <ExperimentChoiceField label={t('evaluation.benchmarkExperimentForm.executionClient')} {...client} />
    <ExperimentChoiceField label={t('evaluation.benchmarkExperimentForm.executionModel')} {...model} />
    <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.concurrency')}
      <Input type="number" required min={1} max={maxConcurrency} value={concurrency || ''} onChange={event => onConcurrency(Number(event.target.value))} />
    </label>
    <div className="space-y-1">
      <label className="block space-y-1 text-sm">{timeoutLabel}
        <Input type={taskTimeout ? 'text' : 'number'} inputMode="numeric" min={minTimeout} max={maxTimeout}
          required={!taskTimeout} placeholder={placeholder} className={showTaskValue ? 'placeholder:text-foreground' : undefined}
          aria-invalid={timeoutError ? true : undefined} aria-describedby={timeoutError || hint ? hintId : undefined}
          value={timeout} onChange={event => onTimeout(event.target.value)} />
      </label>
      {timeoutError ? <div id={hintId} role="alert" className="text-xs text-error">{timeoutError}</div>
        : hint && <div id={hintId} className="text-xs text-foreground-muted">{hint}</div>}
    </div>
  </div>;
}
