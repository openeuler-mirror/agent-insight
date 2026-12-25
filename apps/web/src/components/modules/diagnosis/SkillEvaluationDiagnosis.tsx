'use client';

import { useState } from 'react';
import { useEvaluationMutation } from '@/components/modules/evaluation/useEvaluationMutation';
import { Button } from '@/components/shared/ui/button';
import { createDebugWorkbenchApi, type SkillDiagnosis } from '@/lib/api/modules/diagnosis/debug-workbench';
import { useI18n } from '@/i18n/provider';

const api = createDebugWorkbenchApi();

export function SkillEvaluationDiagnosis({ projectId, name, version }: { projectId: string; name: string; version: number }) {
  const { t: translate } = useI18n();
  const mutation = useEvaluationMutation();
  const [diagnosis, setDiagnosis] = useState<SkillDiagnosis>();
  return <section className="space-y-3 rounded-md border border-border p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto font-semibold">{translate('diagnosis.skill-evaluation-diagnosis.skill-evaluation-diagnosis')}</h2>
      <Button size="sm" variant="outline" disabled={mutation.busy} onClick={() => void mutation.run('diagnose', async (signal, key) => {
        const result = await api.diagnoseSkill(projectId, name, version, key, signal);
        if (!signal.aborted) setDiagnosis(result);
      })}>{mutation.busy ? translate('diagnosis.skill-evaluation-diagnosis.diagnosing') : translate('diagnosis.skill-evaluation-diagnosis.generate-diagnosis')}</Button>
    </div>
    <p className="text-sm text-foreground-muted">{translate('diagnosis.skill-evaluation-diagnosis.use-v')}{version}{" "}{translate('diagnosis.skill-evaluation-diagnosis.saved-results-from-a-b-tests-case-analysis')}</p>
    {mutation.error && <p role="alert" className="text-sm text-error">{mutation.error}</p>}
    {diagnosis && <dl className="space-y-2 text-sm">
      <div><dt className="font-medium">{translate('diagnosis.skill-evaluation-diagnosis.problems')}</dt><dd className="whitespace-pre-wrap break-words">{diagnosis.problem}</dd></div>
      <div><dt className="font-medium">{translate('diagnosis.skill-evaluation-diagnosis.suggestions')}</dt><dd className="whitespace-pre-wrap break-words">{diagnosis.suggestion}</dd></div>
      <div><dt className="sr-only">{translate('diagnosis.skill-evaluation-diagnosis.diagnosis-source')}</dt><dd className="text-foreground-muted">{diagnosis.mode === 'llm' ? diagnosis.modelLabel || translate('diagnosis.skill-evaluation-diagnosis.model-based-diagnosis') : translate('diagnosis.skill-evaluation-diagnosis.basic-diagnosis')}</dd></div>
      {diagnosis.errorMessage && <div><dt className="sr-only">{translate('diagnosis.skill-evaluation-diagnosis.diagnosis-tips')}</dt><dd role="alert" className="text-error">
        {diagnosis.errorMessage} · {diagnosis.warningCode || 'DIAGNOSIS_MODEL_FALLBACK'}
      </dd></div>}
    </dl>}
  </section>;
}
