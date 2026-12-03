'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import type { EvaluatorDescriptor } from '@/lib/api/evaluation';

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
  const labels = presetInputLabels(t, item.required);
  const list = t('evaluation.shared.listSeparator');
  const sections = [
    { label: t('evaluation.evaluatorDetail.currentVersion'), value: item.version },
    ...(description ? [{ label: t('evaluation.presetParity.description'), value: description }] : []),
    ...(info?.metric ? [{ label: t('evaluation.presetParity.scenarios'), value: t('evaluation.presetParity.' + info.metric + 'Scenarios') }] : []),
    { label: t('evaluation.evaluatorDetail.requiredInputs'), value: labels.join(list) || t('evaluation.evaluatorDetail.none') },
    ...(info ? [{ label: t('evaluation.presetParity.runMode'),
      value: t(info.type === 'code' ? 'evaluation.presetParity.deterministic' : 'evaluation.presetParity.modelJudge') }] : []),
    ...(info?.metrics ? [
      { label: t('evaluation.presetParity.output'), value: t('evaluation.presetParity.scoreAndEvidence', { metrics: info.metrics.join(list) }) },
      { label: t('evaluation.presetParity.results'), value: t('evaluation.presetParity.resultEvaluation') },
    ] : []),
  ];
  return <dl aria-label={name} className="grid gap-3 text-sm">
    {sections.map(({ label, value }) => <div key={label} className="rounded-md border border-border bg-background-secondary px-3.5 py-2.5">
      <dt className="text-xs font-semibold text-foreground-muted">{label}</dt>
      <dd className="mt-1.5 text-xs leading-5 text-foreground">{value}</dd>
    </div>)}
  </dl>;
}

export function PresetEvaluatorModal({ item, name, description, onClose }: {
  item: EvaluatorDescriptor;
  name: string;
  description?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const href = '/metrics/evaluators/' + encodeURIComponent(item.key) + '?' + new URLSearchParams({ version: item.version });
  return <dialog ref={dialog} className="m-auto max-h-[88vh] w-[calc(100%-2rem)] max-w-[760px] overflow-auto rounded-xl border border-border bg-card p-[22px] text-foreground shadow-xl backdrop:bg-black/45"
    aria-labelledby="preset-evaluator-title" onClose={onClose} onClick={event => {
      if (event.target === event.currentTarget) {
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.current?.close();
      }
    }}>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2"><h2 className="text-lg font-semibold" id="preset-evaluator-title">{name}</h2>
        <span className="rounded bg-primary-subtle px-2 py-0.5 text-xs font-medium text-primary">{t('evaluation.evaluatorLibrary.presetTab')}</span>
      </div>
      <Button size="sm" type="button" variant="outline" aria-label={t('common.close')} onClick={() => dialog.current?.close()}>×</Button>
    </div>
    <PresetEvaluatorContent item={item} name={name} description={description} />
    <div className="mt-4 flex justify-end gap-2">
      <Button asChild size="sm" variant="outline"><Link href={href}>{t('evaluation.evaluatorDetail.registeredVersions')}</Link></Button>
      <Button size="sm" type="button" variant="outline" onClick={() => dialog.current?.close()}>{t('common.close')}</Button>
    </div>
  </dialog>;
}
