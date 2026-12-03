'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { WandSparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import type { DiagnosisRun, DiagnosisSkillBaseline } from '@/lib/api/diagnosis';
import { createOptimizationClient, type SkillVersionFiles } from '@/lib/api/optimization';
import { errorMessage } from '@/lib/api/observation';

const api = createOptimizationClient();
const baselineKey = (skill: DiagnosisSkillBaseline) => JSON.stringify([skill.name, skill.version, skill.digest]);

export function DiagnosisOptimizationDraft({ projectId, run }: { projectId: string; run: DiagnosisRun }) {
  const { t } = useI18n();
  const findings = (run.findings ?? []).flatMap((finding, index) =>
    finding.skill?.digest ? [{ index, skill: finding.skill, explanation: finding.explanation }] : []);
  const skills = [...new Map(findings.map(finding => [baselineKey(finding.skill), finding.skill])).entries()];
  const [chosen, setChosen] = useState(skills[0]?.[0] ?? '');
  const [version, setVersion] = useState<SkillVersionFiles>();
  const [selected, setSelected] = useState<number[]>([]);
  const [constraints, setConstraints] = useState('');
  const [failure, setFailure] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [candidateId, setCandidateId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const replay = useRef<{ input: string; key: string } | null>(null);
  const baseline = skills.find(([key]) => key === chosen)?.[1];
  const baselineName = baseline?.name;
  const baselineVersion = baseline?.version;
  const baselineDigest = baseline?.digest;
  useEffect(() => () => operation.current?.abort(), []);

  useEffect(() => {
    if (!baselineName || !baselineVersion || !baselineDigest) return;
    const controller = new AbortController();
    api.getVersion(projectId, baselineName, baselineVersion, controller.signal, true).then(result => {
      if (controller.signal.aborted) return;
      if (result.skill.digest !== baselineDigest) setMismatch(true);
      else setVersion(result);
    }, error => {
      if (!controller.signal.aborted) setFailure(errorMessage(error));
    });
    return () => controller.abort();
  }, [projectId, baselineName, baselineVersion, baselineDigest]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!version || !selected.length || operation.current || candidateId) return;
    const selection = { findings: [...selected].sort((left, right) => left - right), constraints: constraints.trim() || undefined };
    const input = JSON.stringify([version.skill, selection]);
    if (replay.current?.input !== input) replay.current = { input, key: crypto.randomUUID() };
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setFailure('');
    try {
      const result = await api.proposeCandidate(projectId, run.id, version.skill, replay.current.key, selection, controller.signal);
      if (!controller.signal.aborted) setCandidateId(result.id);
    } catch (error) {
      if (!controller.signal.aborted) setFailure(errorMessage(error));
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="overflow-hidden rounded-lg border border-border text-sm">
    <h2 className="flex items-center gap-2 border-b border-border px-4 py-3 font-medium">
      <WandSparkles className="size-4 text-primary" aria-hidden />{t('diagnosis.runParity.optimizationDraft')}
    </h2>
    {!skills.length ? <p className="p-4 text-foreground-muted">{t('diagnosis.runParity.noVerifiedSkillFindings')}</p> :
      <form className="space-y-3 bg-background-secondary p-4" onSubmit={submit}>
        <label className="block">
          <span className="mb-1 block font-medium">{t('diagnosis.runParity.pickSkill')}</span>
          <select className="w-full rounded-md border border-border bg-background p-2 sm:max-w-md"
            value={chosen} disabled={busy} onChange={event => {
              setChosen(event.target.value);
              setVersion(undefined);
              setSelected([]);
              setMismatch(false);
              setCandidateId(undefined);
              setFailure('');
            }}>
            {skills.map(([key, skill]) => <option key={key} value={key}>{skill.name} · v{skill.version}</option>)}
          </select>
        </label>
        {!version && !mismatch && !failure && <p role="status" className="text-foreground-muted">{t('optimization.skillOptimization.loadingVersion')}</p>}
        {mismatch && <p role="alert" className="text-error">{t('diagnosis.runParity.baselineMismatch')}</p>}
        {version?.fileContents && <details className="space-y-2 rounded-md border border-border bg-card p-2">
          <summary className="cursor-pointer">{t('diagnosis.runParity.confirmedBaseline')}</summary>
          {Object.entries(version.fileContents).map(([file, content]) => <details key={file} className="pl-2">
            <summary className="cursor-pointer break-all">{file}</summary>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{content}</pre>
          </details>)}
        </details>}
        <fieldset className="space-y-2" disabled={busy || !!candidateId}>
          <legend className="mb-2 font-medium">{t('diagnosis.runParity.chooseFindings')}</legend>
          {findings.filter(finding => baselineKey(finding.skill) === chosen).map(finding => <label key={finding.index} className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={selected.includes(finding.index)}
              disabled={selected.length >= 30 && !selected.includes(finding.index)}
              onChange={event => setSelected(current => event.target.checked ? [...current, finding.index] : current.filter(index => index !== finding.index))} />
            <span className="break-words">{finding.explanation}</span>
          </label>)}
        </fieldset>
        <label className="block">
          <span className="mb-1 block font-medium">{t('diagnosis.runParity.constraints')}</span>
          <textarea className="block w-full rounded-md border border-border bg-background p-2" rows={3} value={constraints}
            maxLength={8000} disabled={busy || !!candidateId} onChange={event => setConstraints(event.target.value)} />
        </label>
        {failure && <p role="alert" className="break-words text-error">{failure}</p>}
        {candidateId && baselineName && <Link className="text-primary hover:underline"
          href={'/skill-opt/' + encodeURIComponent(baselineName) + '/' + baselineVersion + '#' + encodeURIComponent(candidateId)}>
          {t('diagnosis.runParity.openDraft')}
        </Link>}
        {!candidateId && <Button size="sm" type="submit" disabled={busy || !version || !selected.length}>
          {busy ? t('platform.accountProvisioning.submitting') : t('diagnosis.runParity.optimizationDraft')}
        </Button>}
      </form>}
  </section>;
}
