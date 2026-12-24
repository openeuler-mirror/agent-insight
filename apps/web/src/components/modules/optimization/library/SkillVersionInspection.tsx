'use client';

import { useI18n } from '@/i18n/provider';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronRight, FileText, Folder } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { SkillOptimizationFilePreview } from '@/components/modules/optimization/SkillOptimizationFilePreview';
import '@/components/modules/optimization/skill-optimization-catalog.css';
import { createSkillLibraryClient, type SkillFlow } from '@/lib/api/modules/optimization/skill-library';
import type { SkillFile } from '@/lib/api/modules/optimization/optimization';
import { skillVersionFileTree, type SkillVersionFileNode } from '../../../../lib/modules/optimization/skill-version-file-tree';

const api = createSkillLibraryClient();
const ExecutionFlow = dynamic(() => import('./SkillExecutionFlow').then(module => module.SkillExecutionFlow), { ssr: false });
type Outcome<T> = { data: T } | { error: unknown };

export function SkillFilePreview({ projectId, name, version, files, content }: {
  projectId: string; name: string; version: number; files: string[]; content: string;
}) {
  const paths = useMemo(() => [...new Set(['SKILL.md', ...files])], [files]);
  const contents = useMemo(() => ({ 'SKILL.md': content }), [content]);
  const load = useCallback((path: string, signal: AbortSignal) => api.getFile(projectId, name, version, path, signal), [projectId, name, version]);
  return <div className="overflow-hidden rounded-md border border-border">
    <SkillOptimizationFilePreview files={contents} paths={paths} loadContent={load} />
  </div>;
}

export function SkillVersionSourcePreview({ projectId, name, version, files, content }: {
  projectId: string; name: string; version: number; files: string[]; content: string;
}) {
  const { t, localeTag } = useI18n();
  const [selected, select] = useState('SKILL.md');
  const tree = useMemo(() => skillVersionFileTree(['SKILL.md', ...files]), [files]);
  const main = useMemo<SkillFile>(() => ({
    isText: true, content, size: new TextEncoder().encode(content).length, truncated: false,
  }), [content]);
  const read = useCallback((signal: AbortSignal) => api.getFile(projectId, name, version, selected, signal), [projectId, name, version, selected]);
  const result = useInsightRead(read, selected !== 'SKILL.md');
  const file = selected === 'SKILL.md' ? main : result?.data;
  const size = file && (file.size > 1024
    ? new Intl.NumberFormat(localeTag, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(file.size / 1024) + ' KB'
    : file.size.toLocaleString(localeTag) + ' B');

  return <div className="grid min-h-72 overflow-hidden rounded-lg border border-border bg-card sm:min-h-[480px] sm:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
    <nav aria-label={t('skills.skillVersionInspection.previewVersionFile')}
      className="max-h-48 overflow-auto border-b border-border bg-background-secondary py-2 sm:max-h-[600px] sm:border-r sm:border-b-0">
      <SkillVersionSourceTree nodes={tree} selected={selected} select={select} />
    </nav>
    <div className="min-w-0">
      <header className="flex flex-wrap items-center justify-between gap-1 border-b border-border px-3 py-2">
        <code className="break-all text-xs text-foreground">{selected}</code>
        {size && <span className="text-xs text-foreground-muted">{size}</span>}
      </header>
      {file ? <SkillVersionSourceContent file={file} /> : <div className="p-4">
        <InsightReadState state={result} loading={t('optimization.skillGeneratorFiles.loadingFile')} />
      </div>}
    </div>
  </div>;
}

function SkillVersionSourceTree({ nodes, selected, select }: {
  nodes: SkillVersionFileNode[]; selected: string; select: (path: string) => void;
}) {
  return <ul className="pl-2">
    {nodes.map(node => 'children' in node ? <li key={node.path + '/'} data-skill-folder={node.path}>
      <span className="flex min-w-0 items-center gap-2 px-2 py-1 text-xs font-medium text-foreground-muted" title={node.path}>
        <Folder size={13} aria-hidden className="shrink-0" /><span className="truncate">{node.name}</span>
      </span>
      <SkillVersionSourceTree nodes={node.children} selected={selected} select={select} />
    </li> : <li key={node.path}>
      <button type="button" aria-current={node.path === selected ? 'true' : undefined} title={node.path} onClick={() => select(node.path)}
        className="flex w-full min-w-0 items-center gap-2 border-l-2 border-transparent px-2 py-1 text-left text-xs hover:bg-background aria-[current=true]:border-primary aria-[current=true]:bg-background aria-[current=true]:text-primary">
        <FileText size={13} aria-hidden className="shrink-0" /><span className="truncate">{node.name}</span>
      </button>
    </li>)}
  </ul>;
}

function SkillVersionSourceContent({ file }: { file: SkillFile }) {
  const { t } = useI18n();
  const noteClass = 'p-4 text-sm text-foreground-muted';
  if (!file.isText) return <p className={noteClass}>
    {t('optimization.skillOptimization.binaryFile')}{file.size}{' ' + t('optimization.skillOptimization.bytesPreviewUnavailable')}
  </p>;
  if (file.truncated) return <p className={noteClass}>{t('skills.skillVersionInspection.fileTooLargeToPreview')}</p>;
  if (!file.content) return <p className={noteClass}>{t('optimization.skillOptimization.thisFileIsEmpty')}</p>;
  return <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap break-words p-4 text-xs leading-relaxed">{file.content}</pre>;
}

function ErrorState({ error }: { error: unknown }) {
  return <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>;
}

export function SkillFlowPanel({ projectId, name, version, onViewContent }: {
  projectId: string;
  name: string;
  version: number;
  onViewContent?: () => void;
}) {
  const { t } = useI18n();
  const contentId = useId();
  const [expanded, setExpanded] = useState(!onViewContent);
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
  const diagram = Boolean(onViewContent && flow?.flow.steps.length);
  const summary = pending ? t('skills.skillVersionInspection.analyzing')
    : flow ? t('skills.executionFlow.summary', { count: flow.flow.steps.length })
      : result && 'data' in result ? t('skills.skillVersionInspection.thisVersionHasNotBeenAnalyzed')
        : result ? t('skills.catalogLifecycle.flowUnavailable') : t('skills.skillVersionInspection.loadingFlow');
  return (
    <section className="space-y-2 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {onViewContent ? <button type="button" className="flex min-w-0 items-start gap-2 text-left"
          aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(value => !value)}>
          <ChevronRight size={14} aria-hidden className={'mt-1 shrink-0 text-foreground-muted transition-transform' + (expanded ? ' rotate-90' : '')} />
          <span>
            <span className="font-medium">{t('skills.executionFlow.expected')}</span>
            <span className="ml-2 font-mono text-xs text-foreground-muted">v{version}</span>
            {!expanded && <span className="mt-1 block text-xs text-foreground-muted">{summary}</span>}
          </span>
        </button> : <h3 className="font-medium">{t('skills.skillVersionInspection.skillFlowAnalysis')}</h3>}
        <div className="flex flex-wrap gap-2">
          {(!onViewContent || flow) && <Button type="button" size="sm" variant="outline" disabled={pending || !result} onClick={() => void parse()}>
            {pending ? t('skills.skillVersionInspection.analyzing') : flow ? t('skill.versions.reparsing') : t('skills.skillVersionInspection.analyzeThisVersion')}
          </Button>}
          {onViewContent && <Button type="button" variant="outline" size="sm" onClick={onViewContent}>{t('skills.catalogLifecycle.openSkillFile')} ↗</Button>}
        </div>
      </div>
      <div id={contentId} hidden={!expanded} className="space-y-2">
        {!result && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillVersionInspection.loadingFlow')}</p>}
        {result && 'error' in result && <ErrorState error={result.error} />}
        {failure && <ErrorState error={failure.error} />}
        {result && 'data' in result && !result.data.parsed && (onViewContent
          ? <div className="rounded-lg bg-background-secondary px-4 py-6 text-center">
            <p className="mb-2.5 text-xs text-foreground-muted" role={pending ? 'status' : undefined}>{summary}</p>
            <Button type="button" size="sm" disabled={pending} onClick={() => void parse()}>{t('skills.executionFlow.parse')}</Button>
          </div>
          : <p className="text-sm text-foreground-muted">{t('skills.skillVersionInspection.thisVersionHasNotBeenAnalyzed')}</p>)}
        {flow && <div className="space-y-2 text-sm">
          {diagram ? <>
            <p className="text-xs text-foreground-muted">{summary}</p>
            {expanded && !pending && <ExecutionFlow key={flow.parsedAt} steps={flow.flow.steps} />}
          </> : <>
            {flow.flow.summary && <p className="whitespace-pre-wrap">{flow.flow.summary}</p>}
            <ol className="list-decimal space-y-2 pl-5">
              {flow.flow.steps.map(step => <li key={step.id}>
                <span className="font-medium">{step.name}</span>
                {step.controlFlowType && <span className="ml-2 text-xs text-foreground-muted">{step.controlFlowType}</span>}
                <p className="break-words text-foreground-muted">{step.description}</p>
              </li>)}
            </ol>
          </>}
          {!!flow.flow.branches?.length && <ul className="space-y-1">
            {flow.flow.branches.map((branch, index) => <li key={`${branch.condition}:${index}`}>
              {branch.condition}{' ' + t('skills.skillVersionInspection.ifMatchedGoTo') + ' '}{branch.trueStepId}{t('skills.skillVersionInspection.otherwiseGoTo') + ' '}{branch.falseStepId}
            </li>)}
          </ul>}
          {!diagram && flow.mermaidCode && <details>
            <summary className="cursor-pointer text-primary">{t('skills.skillVersionInspection.viewMermaidSource')}</summary>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-xs">{flow.mermaidCode}</pre>
          </details>}
        </div>}
      </div>
    </section>
  );
}
