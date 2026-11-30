'use client';

import Link from 'next/link';
import { useState } from 'react';
import { insightSelectClass } from '@/components/evaluation/InsightReadState';
import { useEvaluationMutation } from '@/components/evaluation/useEvaluationMutation';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  createAgentRuntimeApi, type AgentInteraction, type AgentRuntimeDraft, type AgentRuntimeResult,
} from '@/lib/api/agent-runtime';
import { AgentInteractionCard } from './AgentInteractionCard';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createAgentRuntimeApi();
const activityLabels = (translate: Translate): Record<string, string> => ({ tool: translate('diagnosis.agent-runtime-console.tool'), subagent: translate('diagnosis.agent-runtime-console.subagent'), todo: translate('diagnosis.agent-runtime-console.to-do'), file_edited: translate('diagnosis.agent-runtime-console.edit-files') });

export function AgentRuntimeConsole({ projectId }: { projectId: string }) {
  const { t: translate } = useI18n();
  const mutation = useEvaluationMutation();
  const [mode, setMode] = useState<'stream' | 'run'>('stream');
  const [result, setResult] = useState<AgentRuntimeResult>();
  const [text, setText] = useState('');
  const [streamId, setStreamId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [interactions, setInteractions] = useState<AgentInteraction[]>([]);
  const [alerts, setAlerts] = useState<string[]>([]);
  const [activity, setActivity] = useState<{ event: string; details: Record<string, unknown> }[]>([]);

  function remove(id: string) { setInteractions(value => value.filter(item => item.requestId !== id)); }
  return <section className="space-y-4">
    <Link href="/diagnosis-runs/debug" className="text-sm text-primary hover:underline">{translate('diagnosis.agent-runtime-console.back-to-agent-debugging')}</Link>
    <PageHeader title={translate('diagnosis.agent-runtime-console.run-a-platform-agent')} />
    <form className="space-y-3 rounded-md border border-border p-4 text-sm" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const value = (name: string) => String(data.get(name) ?? '').trim();
      const query = value('query');
      if (!query) return;
      const version = value('version');
      const draft: AgentRuntimeDraft = {
        projectId, query, sessionId: sessionId.trim() || undefined, sessionTitle: value('title') || undefined,
        skill: value('skill') || undefined, skillVersion: version ? Number(version) : undefined,
        system: value('system') || undefined, modelConfigId: value('modelConfigId') || undefined,
      };
      const interactionPolicy = value('policy') === 'auto-allow' ? 'auto-allow' : 'auto-deny';
      void mutation.run(JSON.stringify([mode, draft, interactionPolicy]), async (signal, key) => {
        setText(''); setResult(undefined); setStreamId(''); setInteractions([]); setAlerts([]); setActivity([]);
        try {
          const done = mode === 'stream'
            ? await api.stream(draft, key, entry => {
              if (signal.aborted) return;
              switch (entry.kind) {
                case 'ready': setStreamId(entry.streamId); break;
                case 'text': setText(value => value + entry.delta); break;
                case 'interaction':
                  setInteractions(value => [...value.filter(item => item.requestId !== entry.request.requestId), entry.request]);
                  break;
                case 'timeout':
                  remove(entry.requestId);
                  setAlerts(value => [...value, entry.error
                    ? [entry.error.message, entry.error.code, entry.error.error_id].join(' · ')
                    : translate('diagnosis.agent-runtime-console.timed-out-waiting-for-a-reply-platform-agent')]);
                  break;
                case 'activity':
                  setActivity(value => [...value.slice(-99), { event: entry.event, details: entry.details }]);
                  break;
              }
            }, signal)
            : await api.run({ ...draft, interactionPolicy }, key, signal);
          if (!signal.aborted) { setResult(done); setSessionId(done.sessionId); }
        } finally {
          if (!signal.aborted) setInteractions([]);
        }
      });
    }}>
      <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.task-input')}<textarea name="query" className="min-h-24 rounded border border-border bg-background p-2"
        required maxLength={20000} disabled={mutation.busy} /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.execution-mode')}<select className={insightSelectClass} value={mode} disabled={mutation.busy}
          onChange={event => setMode(event.target.value === 'run' ? 'run' : 'stream')}>
          <option value="stream">{translate('diagnosis.agent-runtime-console.stream-execution-and-respond-to-the-agent')}</option>
          <option value="run">{translate('diagnosis.agent-runtime-console.wait-for-the-final-result')}</option>
        </select></label>
        {mode === 'run' && <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.tool-permissions')}<select className={insightSelectClass} name="policy" disabled={mutation.busy}>
          <option value="auto-deny">{translate('diagnosis.agent-runtime-console.reject-operations-requiring-confirmation')}</option>
          <option value="auto-allow">{translate('diagnosis.agent-runtime-console.allow-operations-requiring-confirmation')}</option>
        </select></label>}
        <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.continue-an-existing-session')}<Input disabled={mutation.busy} value={sessionId} onChange={event => setSessionId(event.target.value)} /></label>
      </div>
      <details className="space-y-2">
        <summary className="cursor-pointer">{translate('diagnosis.agent-runtime-console.run-options')}</summary>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.load-skill')}<Input name="skill" disabled={mutation.busy} /></label>
          <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.select-a-skill-version')}<Input name="version" type="number" min={0} disabled={mutation.busy} /></label>
          <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.session-title')}<Input name="title" disabled={mutation.busy} /></label>
          <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.model-configuration-id')}<Input name="modelConfigId" disabled={mutation.busy} /></label>
        </div>
        <label className="grid gap-1">{translate('diagnosis.agent-runtime-console.system-prompt')}<textarea name="system" className="min-h-16 rounded border border-border bg-background p-2" disabled={mutation.busy} /></label>
      </details>
      <Button size="sm" type="submit" disabled={mutation.busy}>{mutation.busy ? translate('diagnosis.agent-runtime-console.running') : translate('diagnosis.agent-runtime-console.run')}</Button>
    </form>
    {mutation.error && <p role="alert" className="text-sm text-error">{mutation.error}</p>}
    {alerts.map((alert, index) => <p key={index} className="text-sm text-error" role="alert">{alert}</p>)}
    {streamId && interactions.map(request => <AgentInteractionCard key={request.requestId} projectId={projectId}
      scope={{ kind: 'agent-stream', streamId }} interaction={request} onSent={remove} />)}
    {(result || text) && <div className="space-y-2 rounded-md border border-border p-4 text-sm">
      <h2 className="font-medium">{translate('diagnosis.agent-runtime-console.agent-output')}</h2>
      <p className="whitespace-pre-wrap break-words">{result?.output ?? text}</p>
      {result?.sessionId && <p className="break-all text-foreground-muted">{translate('diagnosis.agent-runtime-console.session')}{" "}{result.sessionId}</p>}
    </div>}
    {activity.length > 0 && <details className="space-y-2 rounded-md border border-border p-4 text-sm">
      <summary className="cursor-pointer font-medium">{translate('diagnosis.agent-runtime-console.execution-activity')}</summary>
      <ol className="space-y-2">{activity.map(({ event, details }, index) => <li key={index}>
        <details><summary className="cursor-pointer">{activityLabels(translate)[event] ?? event}{typeof details.name === 'string' && ' · ' + details.name}</summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(details, null, 2)}</pre>
        </details>
      </li>)}</ol>
    </details>}
  </section>;
}
