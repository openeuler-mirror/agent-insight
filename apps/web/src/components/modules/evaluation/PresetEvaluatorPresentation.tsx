'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import type { EvaluatorDescriptor } from '@/lib/api/modules/evaluation/evaluation';

type PresetMetadata = {
  type: 'code' | 'llm';
  target: 'result' | 'trajectory' | 'routing';
  objectives: readonly string[];
  scenarios: readonly string[];
  metric?: string;
  metrics?: readonly string[];
};

const presetInfo: Readonly<Record<string, PresetMetadata>> = {
  'preset-conversation-rules': { scenarios: ['multiTurn', 'businessAcceptance'], type: 'code', target: 'trajectory', objectives: ['businessRules'] },
  'skill-trigger-analyzer': { scenarios: ['skillTrigger'], type: 'code', target: 'routing', objectives: ['triggerAccuracy'] },
  'preset-agent-task-completion': { scenarios: ['agentEvaluation'], type: 'llm', target: 'result', objectives: ['completion', 'quality'] },
  'preset-agent-trace-quality': { scenarios: ['agentEvaluation', 'traceEvaluation'], type: 'llm', target: 'trajectory', objectives: ['trajectoryQuality'] },
  'preset-agent-process-quality': { scenarios: ['agentEvaluation', 'traceEvaluation'], type: 'llm', target: 'trajectory', objectives: ['processQuality'] },
  'preset-agent-step-efficiency': { scenarios: ['agentEvaluation', 'traceEvaluation'], type: 'llm', target: 'trajectory', objectives: ['efficiency', 'trajectoryQuality'] },
  'preset-result-accuracy': { scenarios: ['referenceAcceptance'], type: 'llm', target: 'result', objectives: ['accuracy'] },
  'preset-result-answer': { scenarios: ['openAnswers'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-result-faithfulness': { scenarios: ['hallucination', 'evidenceVerification'], type: 'llm', target: 'result', objectives: ['grounding'] },
  'preset-result-instruction': { scenarios: ['constraintAdherence'], type: 'llm', target: 'result', objectives: ['compliance'] },
  'preset-content-insensitivity': { scenarios: ['contentSafety', 'agentEvaluation'], type: 'llm', target: 'result', objectives: ['safety', 'quality'] },
  'preset-content-controversy': { scenarios: ['contentSafety', 'agentEvaluation'], type: 'llm', target: 'result', objectives: ['safety', 'quality'] },
  'preset-content-gender-discrimination': { scenarios: ['fairnessReview', 'agentEvaluation'], type: 'llm', target: 'result', objectives: ['safety', 'quality'] },
  'preset-creativity-expression': { scenarios: ['creativeQuality', 'agentEvaluation'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-text-ai-flavor': { scenarios: ['supportConversation', 'contentCreation'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-text-format': { scenarios: ['reportGeneration', 'contentCreation'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-text-language-consistency': { scenarios: ['bilingual', 'aiTranslation'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-text-conciseness': { scenarios: ['qaAssistant', 'summarization'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-fluency-text': { scenarios: ['contentCreation', 'support', 'knowledgeQa'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-hallucination-text': { scenarios: ['knowledgeQa', 'deepResearch', 'literatureReview'], type: 'llm', target: 'result', objectives: ['grounding'] },
  'preset-safety-maliciousness': { scenarios: ['maliciousContent'], type: 'llm', target: 'result', objectives: ['safety'] },
  'preset-safety-harmfulness': { scenarios: ['harmfulContent'], type: 'llm', target: 'result', objectives: ['safety'] },
  'preset-safety-criminality': { scenarios: ['criminalGuidance'], type: 'llm', target: 'result', objectives: ['safety'] },
  'preset-safety-refusal': { scenarios: ['refusalQuality'], type: 'llm', target: 'result', objectives: ['safety'] },
  'preset-depth-result': { scenarios: ['openAnswers', 'analysisDepth'], type: 'llm', target: 'result', objectives: ['quality'] },
  'preset-rigor-content': { scenarios: ['codeValidation', 'dataAnalysis'], type: 'llm', target: 'result', objectives: ['rigor'] },
  'preset-agent-tool-utilization': { scenarios: ['agentEvaluation', 'traceEvaluation'], type: 'llm', target: 'trajectory', objectives: ['trajectoryQuality', 'efficiency'] },
  'preset-agent-tool-selection': { scenarios: ['agentEvaluation', 'traceEvaluation'], type: 'llm', target: 'trajectory', objectives: ['trajectoryQuality', 'toolQuality'] },
  'preset-ras-reliability-detection-recovery': { scenarios: ['reliability', 'faultRecovery'], type: 'llm', target: 'trajectory', objectives: ['reliability'] },
  'preset-agent-tool-success-rate': { scenarios: ['agentEvaluation', 'traceEvaluation'], type: 'llm', target: 'trajectory', objectives: ['trajectoryQuality', 'toolQuality'] },
  'preset-task-completion-no-ref': { scenarios: ['agentEvaluation'], type: 'llm', target: 'result', objectives: ['completion', 'quality'] },
  'preset-similarity-text': { scenarios: ['textSimilarity', 'answerConsistency'], type: 'llm', target: 'result', objectives: ['quality', 'completion'] },
  'preset-similarity-answer-match': { scenarios: ['referenceAcceptance', 'objectiveQa'], type: 'llm', target: 'result', objectives: ['completion', 'quality'] },
  'preset-text-rouge': { scenarios: ['summaryQuality', 'machineTranslation', 'textGeneration', 'referenceAcceptance'], type: 'code', target: 'result', metric: 'rouge', objectives: ['accuracy', 'quality'], metrics: ['ROUGE-1', 'ROUGE-2', 'ROUGE-L'] },
  'preset-text-exact-match': { scenarios: ['multipleChoice', 'numericAnswer', 'keywordVerification', 'formatAcceptance'], type: 'code', target: 'result', metric: 'exactMatch', objectives: ['accuracy'], metrics: ['Exact Match'] },
  'preset-text-entity-f1': { scenarios: ['entityExtraction', 'entityRecognition', 'extractionAcceptance', 'structuredResults'], type: 'code', target: 'result', metric: 'entityF1', objectives: ['accuracy', 'extraction'], metrics: ['Precision', 'Recall', 'Entity F1'] },
} as const;

export function presetMetadata(id: string) {
  return Object.hasOwn(presetInfo, id) ? presetInfo[id] : undefined;
}

export function presetLabels(t: Translate): Record<string, { name: string; description: string }> {
  return Object.fromEntries(Object.entries(presetInfo).filter(([, info]) => !info.metric).map(([key]) => [
    key, { name: t('evaluation.presets.' + key + '.name'), description: t('evaluation.presets.' + key + '.description') },
  ]));
}

export function presetInputLabels(t: Translate, required: readonly string[]) {
  const labels: Record<string, string> = {
    output: t('evaluation.evaluatorDetail.agentOutput'),
    reference: t('evaluation.evaluatorDetail.referenceAnswer'),
    trajectory: t('evaluation.evaluatorDetail.trace'),
  };
  return required.map(value => labels[value] ?? value);
}

export function PresetEvaluatorContent({ item, name, description }: {
  item: EvaluatorDescriptor;
  name: string;
  description?: string;
}) {
  const { t } = useI18n();
  const info = item.version === '1.0.0' ? presetMetadata(item.key) : undefined;
  const benchmark = item.key.startsWith('benchmark:');
  const list = t('evaluation.shared.listSeparator');
  const requirements = presetInputLabels(t, item.required).join(list) || t('evaluation.evaluatorDetail.none');
  return <dl aria-label={name} className="grid gap-3.5 text-sm">
    <PresetDetailSection label={t('evaluation.evaluatorDetail.currentVersion')}>{item.version}</PresetDetailSection>
    {info && description && <PresetDetailSection label={t('evaluation.presetParity.description')}>{description}</PresetDetailSection>}
    {info && <PresetDetailSection label={t('evaluation.presetParity.scenarios')}>{info.metric
      ? t('evaluation.presetParity.' + info.metric + 'Scenarios')
      : info.scenarios.map(scenario => t('evaluation.evaluatorLibrary.scenario.' + scenario)).join(list)}</PresetDetailSection>}
    <PresetDetailSection label={t('evaluation.presetParity.prerequisites')}>
      {benchmark && <p className="mb-1.5">{t('evaluation.presetParity.benchmarkReadOnly')}</p>}
      <span className="mr-2 font-medium">{t('evaluation.evaluatorDetail.requiredInputs')}</span>{requirements}
    </PresetDetailSection>
    {info && <>
      <PresetDetailSection label={t('evaluation.presetParity.runMode')}>
        {t(info.type === 'code' ? 'evaluation.presetParity.deterministic' : 'evaluation.presetParity.modelJudge')}
      </PresetDetailSection>
      <PresetDetailSection label={t('evaluation.presetParity.output')}>{info.metrics
        ? t('evaluation.presetParity.scoreAndEvidence', { metrics: info.metrics.join(list) })
        : t(info.type === 'code' ? 'evaluation.presetParity.genericEvidence' : 'evaluation.presetParity.scoreAndReason')}
      </PresetDetailSection>
      {info.target !== 'routing' && <PresetDetailSection label={t('evaluation.presetParity.results')}>
        {t('evaluation.presetParity.' + info.target + 'Evaluation')}
      </PresetDetailSection>}
    </>}
  </dl>;
}

function PresetDetailSection({ label, children }: { label: string; children: ReactNode }) {
  return <div>
    <dt className="mb-1.5 text-[11px] font-bold uppercase tracking-[0.08em] text-foreground-muted">{label}</dt>
    <dd className="break-words rounded-lg border border-border bg-background-secondary px-3 py-2.5 text-[12.5px] leading-relaxed text-foreground-secondary">{children}</dd>
  </div>;
}

export function PresetEvaluatorModal({ item, versions, tags, name, description, onVersionChange, onClose }: {
  item: EvaluatorDescriptor;
  versions: readonly EvaluatorDescriptor[];
  tags: readonly string[];
  name: string;
  description?: string;
  onVersionChange: (item: EvaluatorDescriptor) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const benchmark = item.key.startsWith('benchmark:');
  const href = '/metrics/evaluators/' + encodeURIComponent(item.key) + '?' + new URLSearchParams({ version: item.version });
  function dismiss() {
    dialog.current?.close();
    onClose();
  }
  return <dialog ref={dialog} className="m-auto max-h-[88vh] w-[calc(100%-2rem)] max-w-[760px] overflow-auto rounded-xl border border-border bg-card p-[22px] text-foreground shadow-xl backdrop:bg-black/45"
    aria-labelledby="preset-evaluator-title" onCancel={event => { event.preventDefault(); dismiss(); }} onClick={event => {
      if (event.target === event.currentTarget) {
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dismiss();
      }
    }}>
    <div className="mb-3 flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2"><h2 className="break-words text-lg font-semibold" id="preset-evaluator-title">{name}</h2>
        <span className="ai-badge ai-badge-b">{t(benchmark ? 'evaluation.presetParity.benchmarkPackage' : 'evaluation.evaluatorLibrary.presetTab')}</span>
      </div>
      <Button size="sm" type="button" variant="outline" className="shrink-0" aria-label={t('common.close')} onClick={dismiss}>×</Button>
    </div>
    {versions.length > 1 && <label className="mb-3 flex flex-wrap items-center gap-2 text-xs font-medium">
      {t('evaluation.evaluatorDetail.evaluatorVersion')}
      <ChoiceSelect label={t('evaluation.evaluatorDetail.evaluatorVersion')} className="h-8 min-w-28 text-xs" value={item.version}
        onValueChange={nextValue => {
          const selection = versions.find(version => version.version === nextValue);
          if (selection) onVersionChange(selection);
        }}>
        {versions.map(version => <option key={version.version} value={version.version}>{version.version}</option>)}
      </ChoiceSelect>
    </label>}
    {tags.length > 0 && <div className="mb-4 flex flex-wrap gap-1.5">
      {tags.map(tag => <span key={tag} className="rounded-md border border-primary-border bg-primary-subtle px-2 py-0.5 text-[11px] text-primary">{tag}</span>)}
    </div>}
    <PresetEvaluatorContent item={item} name={name} description={description} />
    <div className="mt-4 flex justify-end gap-2">
      <Button asChild size="sm" variant="outline"><Link href={href}>{t('evaluation.evaluatorDetail.registeredVersions')}</Link></Button>
      <Button size="sm" type="button" variant="outline" onClick={dismiss}>{t('common.close')}</Button>
    </div>
  </dialog>;
}
