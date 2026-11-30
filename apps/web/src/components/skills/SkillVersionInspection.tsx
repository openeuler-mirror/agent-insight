'use client';

import { useI18n } from '@/i18n/provider';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/api/observation';
import type { SkillFile } from '@/lib/api/optimization';
import { createSkillLibraryClient, type SkillFlow } from '@/lib/api/skill-library';

const api = createSkillLibraryClient();
type Outcome<T> = { data: T } | { error: unknown };

function VersionFile({ projectId, name, version, file }: {
  projectId: string; name: string; version: number; file: string;
}) {
  const { localeTag, t } = useI18n();
  const [result, setResult] = useState<Outcome<SkillFile>>();
  useEffect(() => {
    const controller = new AbortController();
    api.getFile(projectId, name, version, file, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name, version, file]);

  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillGeneratorFiles.loadingFile')}</p>;
  if ('error' in result) return <ErrorState error={result.error} />;
  if (!result.data.isText) return <p className="text-sm text-foreground-muted">{t('optimization.skillGeneratorFiles.binaryFile') + ' '}{result.data.size.toLocaleString(localeTag)}{' ' + t('skills.skillVersionInspection.bytesDownloadTheZipForTheFullFile')}</p>;
  return <>
    {result.data.truncated && <p className="text-sm text-foreground-muted">{t('skills.skillVersionInspection.onlyPartOfThisLargeFileIsDisplayed')}</p>}
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border p-4 text-sm">
      {result.data.content || t('optimization.skillOptimization.thisFileIsEmpty')}
    </pre>
  </>;
}

export function SkillFilePreview({ projectId, name, version, files, content }: {
  projectId: string; name: string; version: number; files: string[]; content: string;
}) {
  const { t } = useI18n();
  const [file, selectFile] = useState('SKILL.md');
  const paths = [...new Set(['SKILL.md', ...files])].sort();
  return (
    <div className="space-y-2">
      <label className="grid max-w-md gap-1 text-sm">{t('skills.skillVersionInspection.previewVersionFile')}<select value={file} onChange={event => selectFile(event.target.value)} className="rounded-md border border-input bg-background p-2">
          {paths.map(path => <option key={path} value={path}>{path}</option>)}
        </select>
      </label>
      {file === 'SKILL.md'
        ? <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border p-4 text-sm">
          {content || t('optimization.skillOptimization.thisFileIsEmpty')}
        </pre>
        : <VersionFile key={file} projectId={projectId} name={name} version={version} file={file} />}
    </div>
  );
}

function ErrorState({ error }: { error: unknown }) {
  return <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>;
}

export function SkillFlowPanel({ projectId, name, version }: { projectId: string; name: string; version: number }) {
  const { t } = useI18n();
  const [result, setResult] = useState<Outcome<SkillFlow>>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.getFlow(projectId, name, version, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => { controller.abort(); active.current?.abort(); };
  }, [projectId, name, version]);

  async function parse() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFailure(undefined);
    try {
      const data = await api.parseFlow(projectId, name, version, controller.signal);
      if (!controller.signal.aborted) setResult({ data });
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const flow = result && 'data' in result && result.data.parsed ? result.data : undefined;
  return (
    <section className="space-y-2 rounded-md border border-border p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">{t('skills.skillVersionInspection.skillFlowAnalysis')}</h3>
        <Button size="sm" variant="outline" disabled={pending || !result} onClick={() => void parse()}>
          {pending ? t('skills.skillVersionInspection.analyzing') : flow ? t('skill.versions.reparsing') : t('skills.skillVersionInspection.analyzeThisVersion')}
        </Button>
      </div>
      {!result && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillVersionInspection.loadingFlow')}</p>}
      {result && 'error' in result && <ErrorState error={result.error} />}
      {failure && <ErrorState error={failure.error} />}
      {result && 'data' in result && !result.data.parsed && <p className="text-sm text-foreground-muted">{t('skills.skillVersionInspection.thisVersionHasNotBeenAnalyzed')}</p>}
      {flow && <div className="space-y-2 text-sm">
        {flow.flow.summary && <p className="whitespace-pre-wrap">{flow.flow.summary}</p>}
        <ol className="list-decimal space-y-2 pl-5">
          {flow.flow.steps.map(step => <li key={step.id}>
            <span className="font-medium">{step.name}</span>
            {step.controlFlowType && <span className="ml-2 text-xs text-foreground-muted">{step.controlFlowType}</span>}
            <p className="break-words text-foreground-muted">{step.description}</p>
          </li>)}
        </ol>
        {!!flow.flow.branches?.length && <ul className="space-y-1">
          {flow.flow.branches.map((branch, index) => <li key={`${branch.condition}:${index}`}>
            {branch.condition}{' ' + t('skills.skillVersionInspection.ifMatchedGoTo') + ' '}{branch.trueStepId}{t('skills.skillVersionInspection.otherwiseGoTo') + ' '}{branch.falseStepId}
          </li>)}
        </ul>}
        {flow.mermaidCode && <details>
          <summary className="cursor-pointer text-primary">{t('skills.skillVersionInspection.viewMermaidSource')}</summary>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-xs">{flow.mermaidCode}</pre>
        </details>}
      </div>}
    </section>
  );
}
