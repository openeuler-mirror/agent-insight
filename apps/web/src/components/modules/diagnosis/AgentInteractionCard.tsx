'use client';

import { useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import {
  createAgentRuntimeApi, type AgentInteraction, type AgentReply, type InteractionScope,
} from '@/lib/api/modules/foundation/agent-runtime/agent-runtime';
import { useEvaluationMutation } from '@/components/modules/evaluation/useEvaluationMutation';
import { useI18n } from '@/i18n/provider';

const api = createAgentRuntimeApi();

export function AgentInteractionCard({ projectId, scope, interaction, onSent }: {
  projectId: string; scope: InteractionScope; interaction: AgentInteraction; onSent: (id: string) => void;
}) {
  const { t: translate } = useI18n();
  const mutation = useEvaluationMutation();
  const [choices, setChoices] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});
  const questions = interaction.kind === 'question' ? interaction.questions : [];
  const structured = questions.length > 0;
  const answers = questions.map((_, index) => [
    ...(choices[index] ?? []), ...(custom[index]?.trim() ? [custom[index].trim()] : []),
  ]);
  const canAnswer = structured ? answers.every(answer => answer.length) : Boolean(custom[0]?.trim());

  function send(payload: AgentReply) {
    void mutation.run(JSON.stringify(payload), async (signal, key) => {
      await api.respond(projectId, scope, payload, key, signal);
      if (!signal.aborted) onSent(interaction.requestId);
    });
  }

  if (interaction.kind === 'permission') return <section className="space-y-2 rounded-md border border-border p-3 text-sm">
    <p className="font-medium">{interaction.title}</p>
    {interaction.patterns?.length ? <p className="break-all text-foreground-muted">{interaction.patterns.join('、')}</p> : null}
    <div className="flex flex-wrap gap-2">
      {([['once', translate('diagnosis.agent-interaction-card.allow-once')], ['always', translate('diagnosis.agent-interaction-card.always-allow')], ['reject', translate('diagnosis.agent-interaction-card.reject')]] as const).map(([reply, label]) =>
        <Button key={reply} size="sm" variant="outline" disabled={mutation.busy} type="button"
          onClick={() => send({ requestId: interaction.requestId, kind: 'permission', reply })}>{label}</Button>)}
    </div>
    {mutation.error && <p role="alert" className="text-error">{mutation.error}</p>}
  </section>;

  return <form className="space-y-3 rounded-md border border-border p-3 text-sm" onSubmit={event => {
    event.preventDefault();
    if (canAnswer) send({ requestId: interaction.requestId, kind: 'question', reply: structured ? answers : [custom[0].trim()] });
  }}>
    <p className="font-medium">{translate('diagnosis.agent-interaction-card.agent-questions')}</p>
    {structured ? questions.map((question, index) => <fieldset key={index} className="space-y-2">
      <legend>{question.header && question.header + ' · '}{question.question}</legend>
      {question.options?.map(option => <label className="flex gap-2" key={option.label}>
        <input type={question.multiple ? 'checkbox' : 'radio'} name={interaction.requestId + '-' + index}
          checked={Boolean(choices[index]?.includes(option.label))} disabled={mutation.busy} onChange={event => {
            const checked = event.target.checked;
            setChoices(previous => ({ ...previous, [index]: question.multiple
              ? checked ? [...(previous[index] ?? []), option.label] : (previous[index] ?? []).filter(label => label !== option.label)
              : [option.label] }));
          }} />
        <span>{option.label}{option.description && ' · ' + option.description}</span>
      </label>)}
      {(question.custom !== false || !question.options?.length) && <label className="grid gap-1">{translate('diagnosis.agent-interaction-card.fill-in-the-answer')}
        <Input value={custom[index] ?? ''} onChange={event => setCustom(previous => ({ ...previous, [index]: event.target.value }))}
          disabled={mutation.busy} />
      </label>}
    </fieldset>) : <label className="grid gap-1">{interaction.question || translate('diagnosis.agent-interaction-card.fill-in-the-answer')}
      <Input value={custom[0] ?? ''} onChange={event => setCustom({ 0: event.target.value })} disabled={mutation.busy} />
    </label>}
    <div className="flex gap-2">
      <Button size="sm" type="submit" disabled={!canAnswer || mutation.busy}>{translate('diagnosis.agent-interaction-card.send-reply')}</Button>
      <Button size="sm" type="button" variant="outline" disabled={mutation.busy}
        onClick={() => send({ requestId: interaction.requestId, kind: 'question', reply: null })}>{translate('diagnosis.agent-interaction-card.skip')}</Button>
    </div>
    {mutation.error && <p role="alert" className="text-error">{mutation.error}</p>}
  </form>;
}
