'use client';

import { useI18n } from '@/i18n/provider';
import Link from 'next/link';
import { Boxes, Check, CircleCheck, Cloud, Copy, Download, Info, KeyRound, Terminal, UserCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { copyTraceText } from '@/lib/shared/client/trace-copy';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import {
  autoGenPackageCommands, collectorReportingTargets, createClientInstallApi, enrollmentTokenExpired, installAssets,
  installationFrameworkLabels, integrationInstallCommands, installerVariants, isPythonSetup, langChainTraceConfig,
  openCodeInstallOptions, otlpExporterConfig, toggleInstallFramework,
  type InstallAsset, type InstallAssetKey, type InstallationAccess, type InstallerPlatform, type InstallerVariant,
  type OpenCodeMajor,
} from '@/lib/api/modules/foundation/device-management/client-install';

const api = createClientInstallApi();
const platformLabels = { linux: 'Linux / WSL', macos: 'macOS', windows: 'Windows PowerShell' };
const selectClass = 'mt-1 block h-9 rounded-md border border-input bg-background px-2';
const quoteForBash = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";

function CopyText({ value, label, expiresAt }: { value: string; label: string; expiresAt?: string }) {
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  return (
    <div className="space-y-2">
      <pre className="overflow-auto rounded-md border border-border bg-background-secondary p-3">{value}</pre>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={async () => {
          if (expiresAt && enrollmentTokenExpired(expiresAt)) {
            setStatus(t('platform.clientInstall.enrollmentTokenExpired'));
            return;
          }
          try {
            await copyTraceText(value);
            setStatus(t('platform.clientInstall.copied'));
          } catch {
            setStatus(t('platform.clientInstall.couldNotCopyAutomaticallySelectTheTextAnd'));
          }
        }}>{label}</Button>
        {status && <p role="status" className="text-xs text-foreground-muted">{status}</p>}
      </div>
    </div>
  );
}

function saveFile(artifact: Blob, filename: string) {
  const url = URL.createObjectURL(artifact);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function eligiblePlatforms(variant: InstallerVariant, frameworks: readonly string[]): InstallerPlatform[] {
  const options: InstallerPlatform[] = installerVariants[variant].platforms;
  return frameworks.includes('dify') || frameworks.includes('mcts-xgovernor')
    ? options.filter(platform => platform !== 'windows')
    : options;
}

function Enrollment({ platform }: { platform: 'linux' | 'macos' }) {
  const { localeTag, t } = useI18n();
  const [result, setResult] = useState<{ installToken?: string; expiresAt: string }>();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!result?.installToken) return;
    const remaining = Math.max(0, Date.parse(result.expiresAt) - Date.now());
    const expiry = window.setTimeout(() => {
      setResult(current => current === result ? { expiresAt: result.expiresAt } : current);
    }, remaining);
    return () => window.clearTimeout(expiry);
  }, [result]);

  const create = useCallback(async () => {
    if (request.current) return;
    const active = new AbortController();
    request.current = active;
    setBusy(true);
    setVisible(false);
    setResult(undefined);
    setError(undefined);
    try {
      const next = await api.enrollmentToken(platform, active.signal);
      if (!active.signal.aborted) setResult(next);
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      if (request.current === active) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [platform]);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  const token = result?.installToken && !enrollmentTokenExpired(result.expiresAt) ? result.installToken : undefined;
  return (
    <section className="space-y-3 rounded-md border border-border p-3">
      <h3 className="font-medium">{t('platform.clientInstall.deviceEnrollmentToken')}</h3>
      <p className="text-foreground-muted">{t('platform.clientInstall.useTheTokenOnceBeforeItExpiresTo')}</p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void create()}>
        {t(busy ? 'platform.clientInstall.generating' : 'platform.clientInstall.generateEnrollmentToken')}
      </Button>
      {error !== undefined && <p role="alert" className="break-words text-error">{errorMessage(error)}</p>}
      {result && (
        <div className="space-y-2">
          <p className="text-foreground-muted">{t('platform.clientInstall.expiresAt') + ' '}<time dateTime={result.expiresAt}>{new Date(result.expiresAt).toLocaleString(localeTag)}</time></p>
          {!token ? <p role="status" className="text-sm text-foreground-muted">{t('platform.clientInstall.enrollmentTokenExpired')}</p>
            : <>
                <Button type="button" size="sm" variant="outline" onClick={() => setVisible(value => !value)}>
                  {visible ? t('platform.clientInstall.hideToken') : t('platform.clientInstall.showToken')}
                </Button>
                {visible && <CopyText key={result.expiresAt} value={token} expiresAt={result.expiresAt}
                  label={t('platform.clientInstall.copyEnrollmentToken')} />}
              </>}
        </div>
      )}
    </section>
  );
}
const frameworks = Object.entries(installationFrameworkLabels).map(([value, label]) => ({ value, label }));
const panelClass = 'space-y-2.5 rounded-xl border px-4 pt-3.5 pb-3';
const sideHeaderClass = 'flex items-center gap-[7px] border-b border-border pb-2 text-[13px] font-semibold';

export function ClientInstall({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [origin, setOrigin] = useState('');
  const [selected, setSelected] = useState(['opencode']);
  const [opencodeMajor, setOpencodeMajor] = useState<'' | OpenCodeMajor>('');
  const [modelProxy, setModelProxy] = useState(false);
  const [difyEndpoint, setDifyEndpoint] = useState('');
  const [mctsRepository, setMctsRepository] = useState('');
  const [identity, setIdentity] = useState<{ access: InstallationAccess; username?: string } | { error: unknown }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setOrigin(window.location.origin);
    api.installationAccess(controller.signal).then(async access => {
      let username = access.username;
      if (!username) {
        const fallback = await api.identity(projectId, controller.signal).catch(() => undefined);
        if (fallback?.principalId.startsWith('account:')) username = fallback.principalId.slice('account:'.length);
      }
      if (!controller.signal.aborted) setIdentity({ access, username });
    }, error => {
      if (!controller.signal.aborted) setIdentity({ error });
    });
    return () => controller.abort();
  }, [projectId, attempt]);

  const access = identity && 'access' in identity ? identity.access : undefined;
  const username = identity && 'username' in identity ? identity.username : undefined;
  const error = identity && 'error' in identity ? identity.error : undefined;
  const apiKey = access?.apiKey;
  const langChainSelected = selected.includes('langchain');
  const llamaIndexSelected = selected.includes('llamaindex');
  const autoGenSelected = selected.includes('autogen');
  const pythonSelected = selected.some(isPythonSetup);
  const usesInstaller = !pythonSelected || llamaIndexSelected;
  const deviceInstallKey = pythonSelected ? undefined : access?.deviceInstallKey;
  const commands = integrationInstallCommands(origin, selected, apiKey, {
    difyEndpoint, mctsRepository, frameworks: access?.frameworks, deviceInstallKey,
    opencodeMajor: opencodeMajor || undefined,
    modelProxy,
  });
  const isDify = selected.includes('dify');
  const isMcts = selected.includes('mcts-xgovernor');
  const langChain = origin && langChainSelected ? langChainTraceConfig(origin, projectId, apiKey) : undefined;
  const otlp = otlpExporterConfig(origin, projectId);
  const targets = origin ? collectorReportingTargets(origin, projectId, selected) : [];
  const available = access?.frameworks;
  const missing = available && usesInstaller ? selected.filter(key => !available.linux.includes(key)
    && !available.macos?.includes(key) && !available.windows.includes(key)) : [];
  const pending = t(identity && 'error' in identity ? 'platform.clientInstall.commandUnavailable' : 'common.loading');
  const unavailable = t('platform.clientInstall.selectedFrameworkUnavailable');
  const windowsUnavailable = commands.windowsMissingFrameworks.length
    ? t('platform.clientInstall.windowsCollectorUnavailable', { frameworks: commands.windowsMissingFrameworks.join(', ') })
    : unavailable;
  const windowsDesktopFrameworks = (['jiuwen', 'trae'] as const)
    .filter(framework => selected.includes(framework))
    .map(framework => installationFrameworkLabels[framework]);
  const linuxMessage = commands.invalid === 'dify' ? t('platform.clientInstall.enterAnHttpSUrlWithoutCredentialsQuery')
    : commands.invalid === 'mcts' ? t('platform.clientInstall.enterMctsAbsolutePath')
      : commands.linuxAvailable || commands.macosAvailable ? pending : unavailable;
  const unixWarnings = (['linux', 'macos'] as const).flatMap(platform => {
    const published = available?.[platform];
    if (!published) return [];
    const names = selected.filter(key => !published.includes(key))
      .map(key => installationFrameworkLabels[key as keyof typeof installationFrameworkLabels]);
    return names.length ? [t('platform.clientInstall.missingCollectors', {
      platform: platformLabels[platform], frameworks: names.join(', '),
    })] : [];
  });
  const unixHeading = commands.macosAvailable ? (commands.linuxAvailable ? 'Linux / macOS / WSL' : 'macOS') : 'Linux / WSL';

  return <div className="mx-auto w-full max-w-[1320px] text-sm">
    <div className="mb-[22px] max-w-[720px] text-[13px] leading-[1.65] text-foreground-secondary">
      <p className="mb-2">{t('platform.clientInstall.introLead')}</p>
      <ul className="grid gap-1.5">
        <InstallIntroItem title={t('platform.clientInstall.introAgents')}>{t('platform.clientInstall.introAgentDetail')}</InstallIntroItem>
        <InstallIntroItem title="LlamaIndex">{t('platform.clientInstall.introLlamaIndex')}</InstallIntroItem>
        <InstallIntroItem title="LangChain / LangGraph">{t('platform.clientInstall.introLangChain')}</InstallIntroItem>
        <InstallIntroItem title="Dify">{t('platform.clientInstall.introDify')}</InstallIntroItem>
      </ul>
    </div>
    <div className="grid items-start gap-[22px] lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex min-w-0 flex-col gap-3.5">
        <InstallHeading icon={<Terminal size={14} />} title={t('platform.clientInstall.agentIntegrations')} badge={selected.length}
          hint={t('platform.clientInstall.pickFrameworkHint')} />
        <FrameworkPicker options={frameworks} selected={selected}
          onToggle={value => setSelected(previous => toggleInstallFramework(previous, value))}
          opencodeMajor={opencodeMajor} onOpencodeMajorChange={setOpencodeMajor}
          modelProxy={modelProxy} onModelProxyChange={setModelProxy} />
        {isDify && <article style={commandCard}>
          <label className="grid gap-1.5 text-[13px] font-medium">
            {t('platform.clientInstall.difyEndpointOptional')}
            <Input type="url" value={difyEndpoint} aria-invalid={commands.invalid === 'dify'} className="font-mono text-xs"
              onChange={event => setDifyEndpoint(event.target.value)} placeholder={origin ? otlp.traceEndpoint : undefined} />
          </label>
          <p style={langfuseNote}>{t('platform.clientInstall.difyEndpointHint')}</p>
        </article>}
        {isMcts && <MctsRepositoryField value={mctsRepository} onChange={setMctsRepository} invalid={commands.invalid === 'mcts'} />}
        {usesInstaller && <CommandCard value={commands.linux} unavailable={linuxMessage} heading={unixHeading}
          label={t('platform.clientInstall.copyInstallCommand')}
          hint={t(isDify ? 'platform.clientInstall.difyCommandHint' : isMcts ? 'platform.clientInstall.mctsCommandHint'
            : deviceInstallKey ? 'platform.clientInstall.residentCommandHint' : 'platform.clientInstall.linuxCommandHint')}>
          {commands.linux && unixWarnings.map(message => <p key={message} style={langfuseNote}>{message}</p>)}
          {commands.linux && selected.includes('xiaoo') && <p style={langfuseNote}>{t('platform.clientInstall.xiaooRequirement')}</p>}
          {selected.includes('qoder') && commands.linux && <p style={langfuseNote}>{t('platform.clientInstall.qoderCliHint')}</p>}
        </CommandCard>}
        {commands.showWindows && <CommandCard value={commands.windows} unavailable={commands.windowsAvailable ? pending : windowsUnavailable}
          heading="Windows (PowerShell)" hint={t(deviceInstallKey ? 'platform.clientInstall.windowsCollectorsOnly' : 'platform.clientInstall.windowsCommandHint')}>
          {commands.windows && commands.windowsMissingFrameworks.length > 0 && <p style={langfuseNote}>{windowsUnavailable}</p>}
          {selected.includes('qoder') && commands.windows && <p style={langfuseNote}>{t('platform.clientInstall.qoderCliHint')}</p>}
          {windowsDesktopFrameworks.length > 0 && <p style={langfuseNote}>
            {t('platform.clientInstall.windowsDesktopRequirement', { frameworks: windowsDesktopFrameworks.join(', ') })}
          </p>}
        </CommandCard>}
        {commands.windowsSetupNoticeKeys.length > 0 && <ul className="space-y-1 px-1 text-xs text-foreground-muted">
          {commands.windowsSetupNoticeKeys.map(key => <li key={key}>{t(key)}</li>)}
          {!commands.showWindows && commands.windowsMissingFrameworks.length > 0 && <li>{windowsUnavailable}</li>}
        </ul>}

        {langChainSelected && <>
          <InstallHeading icon={<Cloud size={14} />} title={t('platform.clientInstall.langChainSection')} badge="Python"
            hint={t('platform.clientInstall.langChainSectionHint')} />
          <CommandCard icon={<Cloud size={14} />} heading={t('platform.clientInstall.langChainEnvironment')}
            hint={t('platform.clientInstall.langChainEnvironmentHint')}
            value={apiKey ? langChain?.environment : undefined} unavailable={langChain?.environment ?? pending}>
            <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-foreground-muted">
              {t('platform.clientInstall.langChainTraceEndpoint')}
              <code className="break-all rounded border border-border bg-background-secondary px-2 py-1">{langChain?.traceEndpoint ?? '—'}</code>
            </p>
            <p style={langfuseNote}>{t('platform.clientInstall.langChainCredentialsHint')}</p>
            {langChain && <CopyText value={langChain.code} label={t('platform.clientInstall.copyApplicationRegistrationCode')} />}
          </CommandCard>
        </>}
        {llamaIndexSelected && <>
          <InstallHeading icon={<Terminal size={14} />} title={installationFrameworkLabels.llamaindex}
            badge={t('platform.clientInstall.llamaindexAppRegistrationShort')} hint={t('platform.clientInstall.llamaIndexInstalledAbove')} />
          <CommandCard heading={t('platform.clientInstall.llamaIndexCode')}
            hint={t('platform.clientInstall.afterInstallingAndConfiguringTheLlamaindexCollectorCall')}
            value="import agent_insight_llamaindex; agent_insight_llamaindex.setup()" />
        </>}
        {autoGenSelected && <AutoGenCard origin={origin} traceEndpoint={origin ? otlp.traceEndpoint : undefined}
          apiKey={apiKey} filename={access?.autoGen?.filename} settled={Boolean(identity)} />}
        {!pythonSelected && <>
          <div className="mt-1 flex items-center gap-3 rounded-[10px] border border-dashed border-border bg-background-secondary px-[18px] py-3.5">
            <span className="grid size-[30px] shrink-0 place-items-center rounded-lg bg-primary-subtle text-primary"><Info size={16} aria-hidden /></span>
            <p className="text-[12.5px] leading-relaxed text-foreground-secondary">
              <strong className="font-semibold text-foreground">{t('platform.clientInstall.installTip')}</strong>{' · '}{t('platform.clientInstall.installTipDetail')}
            </p>
          </div>
          <AdvancedInstallOptions origin={origin} projectId={projectId} apiKey={apiKey} selected={selected} difyEndpoint={difyEndpoint} mctsRepository={mctsRepository}
            onMctsRepositoryChange={setMctsRepository} availableFrameworks={access?.frameworks}
            {...openCodeInstallOptions(selected, { opencodeMajor: opencodeMajor || undefined, modelProxy })} />
        </>}
      </div>

      <aside className="grid gap-3.5 lg:sticky lg:top-0">
        <section className={panelClass + ' border-primary-border bg-primary-subtle'}>
          <h2 className={sideHeaderClass + ' border-primary-border text-primary'}><KeyRound size={13} aria-hidden />{t('platform.clientInstall.yourApiKey')}</h2>
          <code className="block break-all rounded-md border border-card-border bg-card px-2.5 py-2 text-[11.5px]">{apiKey ?? pending}</code>
          {apiKey && <CopyButton value={apiKey} label={t('platform.clientInstall.copyPersonalKey')} icon />}
          {error !== undefined && <div className="space-y-2">
            <p role="alert" className="break-words text-xs text-error">{errorMessage(error)}</p>
            <div className="flex flex-wrap items-center gap-2">
              {error instanceof ApiRequestError && error.status === 401 &&
                <Link className="text-xs text-primary hover:underline" href="/login">{t('platform.clientInstall.connectToProject')}</Link>}
              <Button type="button" size="sm" variant="outline" onClick={() => { setIdentity(undefined); setAttempt(value => value + 1); }}>
                {t('platform.clientInstall.retryConnection')}
              </Button>
            </div>
          </div>}
          <p className="text-[11.5px] leading-relaxed text-foreground-muted">{t('platform.clientInstall.apiKeyHint')}</p>
        </section>
        <section className={panelClass + ' border-card-border bg-card'}>
          <h2 className={sideHeaderClass}>
            <CircleCheck size={13} aria-hidden className={apiKey ? 'text-success' : 'text-foreground-muted'} />{t('platform.clientInstall.connectionInfo')}
          </h2>
          <dl>
            <ConnectionRow title={t('accounts.username')} value={username ?? (error instanceof ApiRequestError && error.status === 401 ? t('platform.clientInstall.notSignedIn') : '—')}
              icon={<UserCircle size={11} aria-hidden />} />
            <ConnectionRow title={t('platform.clientInstall.platformUrl')} value={origin || '—'} mono />
            <ConnectionRow title="API Key" value={apiKey ? t('platform.clientInstall.keyReady') : pending} />
          </dl>
          <h3 className="flex items-center justify-between gap-2 text-xs font-semibold">{t('platform.clientInstall.activeChannels')}
            <span className={badgeClass}>{targets.length}</span>
          </h3>
          {missing.length > 0 && <p role="status" className="text-[11px] text-foreground-muted">
            {t('platform.clientInstall.missingInstallers', {
              names: missing.map(key => installationFrameworkLabels[key as keyof typeof installationFrameworkLabels]).join(' · '),
            })}
          </p>}
          {targets.length ? <>
            <ul className="grid gap-2">
              {targets.map(target => <li key={target.key} className="space-y-1 rounded-lg border border-border bg-background-secondary px-2.5 py-2">
                <p className="text-xs font-semibold">{t(target.label)}</p>
                <code title={target.url} className="block break-all text-[11px] text-foreground-secondary">{target.url}</code>
                <p className="text-[11px] text-foreground-muted">{target.frameworks.map(key => installationFrameworkLabels[key]).join(' · ')}</p>
              </li>)}
            </ul>
            <p className="text-[11px] leading-relaxed text-foreground-muted">{t('platform.clientInstall.channelsAggregationHint')}</p>
          </> : <p className="text-xs text-foreground-muted">{t('platform.clientInstall.channelTerminalChoice')}</p>}
        </section>
      </aside>
    </div>
  </div>;
}

function InstallIntroItem({ title, children }: { title: string; children: ReactNode }) {
  return <li className="flex items-start gap-2">
    <span className="mt-[7px] size-[5px] shrink-0 rounded-full bg-primary" aria-hidden />
    <span><strong className="font-semibold text-foreground">{title}</strong>{' '}{children}</span>
  </li>;
}

function MctsRepositoryField({ value, onChange, invalid }: { value: string; onChange: (value: string) => void; invalid: boolean }) {
  const { t } = useI18n();
  return <article style={commandCard}>
    <label className="grid gap-1.5 text-[13px] font-medium">
      {t('platform.clientInstall.absolutePathToTheMctsRepositoryOnThe')}
      <Input required value={value} aria-invalid={value.length > 0 && invalid} className="font-mono text-xs"
        onChange={event => onChange(event.target.value)} placeholder="/opt/MCTS" />
    </label>
    <p style={langfuseNote}>{t('platform.clientInstall.runTheScriptOnTheHostThatRuns')}</p>
  </article>;
}

const badgeClass = 'inline-flex rounded-full border border-border bg-background-secondary px-2 py-px font-mono text-[11px] font-semibold text-foreground-secondary';

function InstallHeading({ icon, title, badge, hint }: { icon: ReactNode; title: string; badge: number | string; hint: string }) {
  return <div className="flex flex-wrap items-center gap-2 border-b border-border px-0.5 pt-0.5 pb-1.5">
    <span className="text-primary" aria-hidden>{icon}</span><h2 className="text-[13.5px] font-semibold">{title}</h2>
    <span className={badgeClass}>{badge}</span><p className="ml-auto text-[11.5px] text-foreground-muted">{hint}</p>
  </div>;
}

function ConnectionRow({ title, value, mono, icon }: { title: string; value: string; mono?: boolean; icon?: ReactNode }) {
  return <div className="flex items-center justify-between gap-3 border-b border-dashed border-border py-[5px]">
    <dt className="flex shrink-0 items-center gap-1 text-[11.5px] text-foreground-muted">{icon}{title}</dt>
    <dd title={value} className={'min-w-0 truncate text-right text-xs font-medium' + (mono ? ' font-mono' : '')}>{value}</dd>
  </div>;
}

const autoGenCode = {
  oldImport: 'from autogen_agentchat.agents import AssistantAgent',
  newImport: 'from agent_insight_autogen import AssistantAgent',
  oldRun: 'result = await team.run(task=task)',
  newRun: [
    'from agent_insight_autogen import AutoGenTrace', '',
    'async with AutoGenTrace.from_env() as insight:',
    '    result = await insight.run(team, task=task)',
  ].join('\n'),
  stream: [
    'from contextlib import aclosing',
    'from agent_insight_autogen import AutoGenTrace', '',
    'async with AutoGenTrace.from_env() as insight:',
    '    async with aclosing(insight.run_stream(team, task=task)) as stream:',
    '        async for message in stream:',
    '            print(message)',
  ].join('\n'),
  other: [
    'from autogen_agentchat.agents import CodeExecutorAgent', '',
    'def get_executor_agent(executor, insight):',
    '    return insight.agent(',
    '        CodeExecutorAgent, name="executor", code_executor=executor',
    '    )',
  ].join('\n'),
};

function AutoGenCard({ origin, traceEndpoint, apiKey, filename, settled }: {
  origin: string; traceEndpoint?: string; apiKey?: string; filename?: string; settled: boolean;
}) {
  const { t } = useI18n();
  const commands = filename ? autoGenPackageCommands(origin, filename, apiKey) : undefined;
  const env = ['AGENT_INSIGHT_TRACE_ENDPOINT=' + (traceEndpoint ?? '<TRACE_ENDPOINT>'), 'AGENT_INSIGHT_API_KEY=' + (apiKey ?? '<API_KEY>')].join('\n');
  return <section aria-label="AutoGen Trace" className="space-y-3 rounded-lg border border-border bg-card p-4">
    <h2 className="text-sm font-semibold">AutoGen Trace</h2>
    <p className="text-xs text-foreground-muted">{t('platform.clientInstall.autoGenIntro')}</p>
    {commands ? <>
      <p className="text-xs text-foreground-muted">{t('platform.clientInstall.autoGenSdk') + ' · v' + commands.version}</p>
      <InstallCode value={commands.install} />
      <CopyButton value={commands.install} />
    </> : <p role="status" className="text-xs text-foreground-muted">
      {t(settled ? apiKey ? 'platform.clientInstall.autoGenUnavailable' : 'platform.clientInstall.commandUnavailable' : 'platform.clientInstall.autoGenLoading')}
    </p>}
    <details className="text-xs text-foreground-muted">
      <summary className="cursor-pointer">{t('platform.clientInstall.autoGenDetails')}</summary>
      <div className="mt-3 space-y-3">
        <p>{t('platform.clientInstall.autoGenEnv')}</p>
        <InstallCode value={env} />
        <CopyButton value={traceEndpoint && apiKey ? env : undefined} />
        <p>{t('platform.clientInstall.autoGenAssistant')}</p>
        <p className="font-semibold">{t('platform.clientInstall.autoGenImports')}</p>
        <p>{t('platform.clientInstall.autoGenBefore')}</p><InstallCode value={autoGenCode.oldImport} />
        <p>{t('platform.clientInstall.autoGenAfter')}</p><InstallCode value={autoGenCode.newImport} /><CopyButton value={autoGenCode.newImport} />
        <p className="font-semibold">{t('platform.clientInstall.autoGenRun')}</p>
        <p>{t('platform.clientInstall.autoGenBefore')}</p><InstallCode value={autoGenCode.oldRun} />
        <p>{t('platform.clientInstall.autoGenAfter')}</p><InstallCode value={autoGenCode.newRun} /><CopyButton value={autoGenCode.newRun} />
        <p>{t('platform.clientInstall.autoGenRunNotes')}</p>
        <p className="font-semibold">{t('platform.clientInstall.autoGenStream')}</p>
        <InstallCode value={autoGenCode.stream} /><CopyButton value={autoGenCode.stream} />
        <p>{t('platform.clientInstall.autoGenStreamNotes')}</p>
        <p className="font-semibold">{t('platform.clientInstall.autoGenOtherAgent')}</p>
        <InstallCode value={autoGenCode.other} /><CopyButton value={autoGenCode.other} />
        <p>{t('platform.clientInstall.autoGenOtherNotes')}</p>
        <p>{t('platform.clientInstall.autoGenLongRunning')}</p>
        <p>{t('platform.clientInstall.autoGenRemote')}</p>
        {commands && <>
          <p>{t('platform.clientInstall.autoGenRefresh')}</p><InstallCode value={commands.refresh} /><CopyButton value={commands.refresh} />
        </>}
        <p>{t('platform.clientInstall.autoGenTraceAvailability')}</p>
      </div>
    </details>
  </section>;
}

function InstallCode({ value }: { value: string }) {
  return <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-background-secondary p-3 text-xs text-foreground">{value}</pre>;
}

function AdvancedInstallOptions({ origin, projectId, apiKey, selected, difyEndpoint, mctsRepository, onMctsRepositoryChange, availableFrameworks,
  opencodeMajor, modelProxy }: {
  origin: string; projectId: string; apiKey?: string; selected: string[]; difyEndpoint: string; mctsRepository: string;
  onMctsRepositoryChange: (value: string) => void;
  availableFrameworks?: InstallationAccess['frameworks'];
  opencodeMajor?: OpenCodeMajor; modelProxy?: boolean;
}) {
  const { t } = useI18n();
  const [platform, setPlatform] = useState<InstallerPlatform>('linux');
  const [variant, setVariant] = useState<InstallerVariant>();
  const [assetKey, setAssetKey] = useState<InstallAssetKey>('bundle');
  const [file, setFile] = useState('ras');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const variantName = variant ?? (selected.length ? 'standard' : 'auto');
  const variantInfo = installerVariants[variantName];
  const selectedFrameworks = variantName === 'standard' ? selected : [];
  const effectiveSelection = 'frameworks' in variantInfo ? variantInfo.frameworks : selectedFrameworks;
  const options = eligiblePlatforms(variantName, effectiveSelection);
  const os = options.includes(platform) ? platform : options[0];
  const profile = integrationInstallCommands(origin, effectiveSelection, undefined, { difyEndpoint, mctsRepository, frameworks: availableFrameworks });
  const needsEnrollment = variantName === 'ras-client' && os !== 'windows';
  const published = availableFrameworks?.[os] ?? (os === 'macos' ? availableFrameworks?.linux : undefined);
  const platformSupported = needsEnrollment || !published || (effectiveSelection.length
    ? effectiveSelection.some(framework => published.includes(framework)) : published.length > 0);
  const filename = 'agent-insight-' + variantName + '-setup.' + (os === 'windows' ? 'ps1' : 'sh');
  const asset: InstallAsset = installAssets[assetKey];
  const assetFilename = assetKey === 'bundle' ? 'agent-insight-' + file + '.tar.gz' : asset.filename ?? file;
  const flags = [
    ...(effectiveSelection.includes('mcts-xgovernor') && profile.invalid !== 'mcts' ? ['AGENT_INSIGHT_MCTS_REPO_DIR=' + quoteForBash(mctsRepository.trim())] : []),
    ...(effectiveSelection.includes('dify') && profile.invalid !== 'dify' && difyEndpoint.trim() ? ['AGENT_INSIGHT_DIFY_ENDPOINT=' + quoteForBash(difyEndpoint.trim())] : []),
  ];
  const command = needsEnrollment
    ? 'read -rs AGENT_INSIGHT_INSTALL_TOKEN\nbash ' + filename + ' --token "$AGENT_INSIGHT_INSTALL_TOKEN"\nunset AGENT_INSIGHT_INSTALL_TOKEN'
    : os === 'windows' ? '.\\' + filename : [...flags, 'bash', filename].join(' ');

  async function download(target: 'script' | 'asset') {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const artifact = target === 'script'
        ? await api.downloadVariant(variantName, os, selectedFrameworks, controller.signal, apiKey, { opencodeMajor, modelProxy })
        : await api.downloadAsset(assetKey, asset.files ? file : undefined, controller.signal);
      if (!controller.signal.aborted) saveFile(artifact, target === 'script' ? filename : assetFilename);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const isDify = selected.includes('dify');
  const otlp = otlpExporterConfig(origin, projectId);

  return <details className="rounded-lg border border-border bg-card p-4">
    <summary className="cursor-pointer text-sm font-semibold">{t('platform.clientInstall.moreSetupOptions')}</summary>
    <div className="mt-4 space-y-5">
      <section className="space-y-3">
        <h3 className="font-semibold">{t('platform.clientInstall.downloadTheClientInstaller')}</h3>
        <div className="flex flex-wrap items-end gap-3">
          <label>{t('platform.clientInstall.installationMethod')}
            <select value={variantName} disabled={busy} className={selectClass} onChange={event => setVariant(event.target.value as InstallerVariant)}>
              {Object.entries(installerVariants).map(([key, value]) => <option value={key} key={key} disabled={key === 'standard' && !selected.length}>{t(value.label)}</option>)}
            </select>
          </label>
          <label>{t('platform.clientInstall.operatingSystem')}
            <select value={os} disabled={busy} className={selectClass} onChange={event => setPlatform(event.target.value as InstallerPlatform)}>
              {options.map(key => <option value={key} key={key}>{platformLabels[key]}</option>)}
            </select>
          </label>
          <Button type="button" onClick={() => void download('script')} disabled={busy || !platformSupported || (variantName === 'standard' && !selected.length)}>
            {t(busy ? 'platform.clientInstall.downloading' : 'platform.clientInstall.downloadInstallScript')}
          </Button>
        </div>
        {variantName === 'mcts-xgovernor' && !selected.includes('mcts-xgovernor') &&
          <MctsRepositoryField value={mctsRepository} onChange={onMctsRepositoryChange} invalid={profile.invalid === 'mcts'} />}
        {needsEnrollment && <Enrollment key={os} platform={os} />}
        {platformSupported && !profile.invalid && (selected.length > 0 || variantName !== 'standard') && <CommandCard value={command}
          label={t('platform.clientInstall.copyInstallCommand')} heading={platformLabels[os]}
          hint={t('platform.clientInstall.openTheDirectoryContainingTheScriptRunThe') + (needsEnrollment ? ' ' + t('platform.clientInstall.runTheFirstLineThenPasteTheEnrollment') : '')} />}
      </section>
      <section className="space-y-3">
        <h3 className="flex items-center gap-2 font-semibold"><Download size={14} className="text-primary" aria-hidden />{t('platform.clientInstall.installationAssets')}</h3>
        <div className="flex flex-wrap items-end gap-3">
          <label>{t('nav.skillsAsset')}
            <select value={assetKey} className={selectClass} disabled={busy} onChange={event => {
              const key = event.target.value as InstallAssetKey;
              const next: InstallAsset = installAssets[key];
              setAssetKey(key);
              setFile(next.files?.[0] ?? '');
            }}>
              {Object.entries(installAssets).map(([key, value]) => <option key={key} value={key}>{t(value.label)}</option>)}
            </select>
          </label>
          {asset.files && <label>{t('platform.clientInstall.file')}
            <select value={file} className={selectClass} disabled={busy} onChange={event => setFile(event.target.value)}>
              {asset.files.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>}
          <Button type="button" variant="outline" disabled={busy} onClick={() => void download('asset')}>{t('platform.clientInstall.downloadAsset')}</Button>
        </div>
        {error !== undefined && <div role="alert" className="space-y-2">
          <p className="break-words text-error">{errorMessage(error)}</p>
          {error instanceof ApiRequestError && error.status === 401 && <Link href="/login" className="text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
        </div>}
      </section>
      {origin && <section className="space-y-3">
        <h3 className="flex items-center gap-2 font-semibold"><Cloud size={14} className="text-primary" aria-hidden />{t('platform.clientInstall.manualOpentelemetrySetup')}</h3>
        <p className="text-foreground-muted">{t(isDify ? 'platform.clientInstall.configureDifyOtlp' : 'platform.clientInstall.setTheApplicationOrCollectorSTraceExport')}</p>
        <CopyText value={isDify ? otlp.difyEnvironment : otlp.environment} label={t('platform.clientInstall.copyIngestionSettings')} />
        {isDify && <div className="space-y-2">
          <p className="text-foreground-muted">{t('platform.clientInstall.configureDifyAgentTrajectory')}</p>
          <CopyText value={otlp.difyAgentEnvironment} label={t('platform.clientInstall.copyDifyAgentTrajectorySettings')} />
        </div>}
        {selected.includes('opencode') && <div className="space-y-2">
          <p className="text-foreground-muted">{t('platform.clientInstall.configureOpenCodeOtlp')}</p>
          <CopyText value={otlp.openCodeEnvironment} label={t('platform.clientInstall.copyOpenCodeOtlpSettings')} />
        </div>}
        {selected.includes('xiaoo') && <div className="space-y-2">
          <p className="text-foreground-muted">{t('platform.clientInstall.configureXiaoOOtlp')}</p>
          <CopyText value={otlp.xiaooEnvironment} label={t('platform.clientInstall.copyXiaoOOtlpSettings')} />
        </div>}
        {selected.includes('claude') && <div className="space-y-2">
          <p className="text-foreground-muted">{t('platform.clientInstall.configureClaudeOtlp')}</p>
          <CopyText value={otlp.claudeEnvironment} label={t('platform.clientInstall.copyClaudeOtlpSettings')} />
        </div>}
      </section>}
    </div>
  </details>;
}

function FrameworkPicker({
    options, selected, onToggle, opencodeMajor, onOpencodeMajorChange, modelProxy, onModelProxyChange,
}: {
    options: readonly { value: string; label: string }[];
    selected: string[];
    onToggle: (value: string) => void;
    opencodeMajor: '' | OpenCodeMajor;
    onOpencodeMajorChange: (value: '' | OpenCodeMajor) => void;
    modelProxy: boolean;
    onModelProxyChange: (value: boolean) => void;
}) {
    const { t } = useI18n();
    return (
        <article style={commandCard}>
            <header style={commandCardHeader}>
                <span style={commandIconBox}><Boxes size={14} strokeWidth={2.2} /></span>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--foreground)', letterSpacing: '-0.01em' }}>
                        {t('platform.clientInstall.pickIntegrations')}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)', marginTop: 1 }}>
                        {t('platform.clientInstall.selectionUpdatesCommands')}
                    </div>
                </div>
            </header>
            <div style={chipRow}>
                {options.map(o => {
                    const active = selected.includes(o.value);
                    return (
                        <button
                            key={o.value}
                            aria-pressed={active}
                            type="button"
                            onClick={() => onToggle(o.value)}
                            style={active ? frameworkChipActive : frameworkChip}
                        >
                            {active && <Check size={12} strokeWidth={2.6} />}
                            {o.label}
                        </button>
                    );
                })}
            </div>
            {!selected.some(isPythonSetup) && <div style={langfuseNote}>
                {t(selected.length ? 'platform.clientInstall.selectedSkipsPrompt' : 'platform.clientInstall.emptyPromptsInTerminal')}
            </div>}
            {(!selected.length || selected.includes('opencode')) && <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <label style={{ fontSize: 12.5, color: 'var(--foreground-secondary)', fontWeight: 500 }}>
                        {t('platform.clientInstall.opencodeMajor')}
                        <select value={opencodeMajor} className={selectClass} aria-label={t('platform.clientInstall.opencodeMajor')}
                            onChange={event => onOpencodeMajorChange(event.target.value as '' | OpenCodeMajor)}>
                            <option value="">{t('platform.clientInstall.opencodeMajorAuto')}</option>
                            <option value="1">1.x</option>
                            <option value="2">2.x</option>
                        </select>
                    </label>
                    <p style={{ ...langfuseNote, flex: '1 1 260px', minWidth: 200 }}>
                        {t('platform.clientInstall.opencodeMajorHint')}
                    </p>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--foreground-secondary)', fontWeight: 500 }}>
                        <input type="checkbox" checked={modelProxy} onChange={event => onModelProxyChange(event.target.checked)} />
                        {t('platform.clientInstall.modelProxy')}
                    </label>
                    <p style={{ ...langfuseNote, flex: '1 1 260px', minWidth: 200 }}>
                        {t('platform.clientInstall.modelProxyHint', {
                            backupPath: '~/.agent-insight/inference-proxy/backups/',
                        })}
                    </p>
                </div>
            </div>}
        </article>
    );
}

function CommandCard({
    value, unavailable, label, heading, hint, icon, children,
}: {
    value?: string;
    unavailable?: string;
    label?: string;
    heading: string;
    hint: string;
    icon?: ReactNode;
    children?: ReactNode;
}) {
    return (
        <article style={commandCard}>
            <header style={commandCardHeader}>
                <span style={commandIconBox} aria-hidden>{icon ?? <Terminal size={14} strokeWidth={2.2} />}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <h3 style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--foreground)', letterSpacing: '-0.01em' }}>
                        {heading}
                    </h3>
                    <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)', marginTop: 1 }}>{hint}</div>
                </div>
                {value && <CopyButton value={value} label={label} icon />}
            </header>
            <div style={commandBox}>
                <code style={commandCode}>{value ?? unavailable}</code>
            </div>
            {children}
        </article>
    );
}

function CopyButton({ value, label, icon }: { value?: string; label?: string; icon?: boolean }) {
  const { t } = useI18n();
  const [result, setResult] = useState<{ value: string; status: 'copied' | 'failed' }>();
  const status = result?.value === value ? result?.status : undefined;
  useEffect(() => {
    if (result?.status !== 'copied') return;
    const timer = window.setTimeout(() => setResult(undefined), 1400);
    return () => window.clearTimeout(timer);
  }, [result]);
  async function copy() {
    if (!value) return;
    try {
      await copyTraceText(value);
      setResult({ value, status: 'copied' });
    } catch {
      setResult({ value, status: 'failed' });
    }
  }
  return <div className="shrink-0">
    <Button type="button" size="sm" variant="outline" disabled={!value} onClick={() => void copy()}
      style={icon ? status === 'copied' ? copiedBtn : ghostBtn : undefined}>
      {icon && (status === 'copied' ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />)}
      {status === 'copied' ? t('platform.clientInstall.copied') : label ?? t('common.copy')}
    </Button>
    {status === 'failed' && <p role="alert" className="mt-1 text-xs text-error">
      {t('platform.clientInstall.couldNotCopyAutomaticallySelectTheTextAnd')}
    </p>}
  </div>;
}

const commandCard: CSSProperties = {
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: 12,
    padding: '14px 18px 16px',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
};

const commandCardHeader: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
};

const commandIconBox: CSSProperties = {
    width: 32,
    height: 32,
    borderRadius: 9,
    background: 'var(--background-secondary)',
    border: '1px solid var(--card-border)',
    display: 'grid',
    placeItems: 'center',
    color: 'var(--foreground-secondary)',
    flexShrink: 0,
};

const chipRow: CSSProperties = {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
};

const frameworkChip: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '6px 13px',
    background: 'var(--background-secondary)',
    color: 'var(--foreground-secondary)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 999,
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
    transition: 'all .12s ease',
    lineHeight: 1.4,
};

const frameworkChipActive: CSSProperties = {
    ...frameworkChip,
    background: 'var(--primary-subtle)',
    color: 'var(--primary)',
    borderColor: 'var(--primary-subtle-border)',
    fontWeight: 600,
};

const commandBox: CSSProperties = {
    background: 'var(--background-secondary)',
    border: '1px solid var(--border)',
    borderRadius: 8,
    padding: '10px 12px',
    maxHeight: 320,
    overflow: 'auto',
};

const commandCode: CSSProperties = {
    color: 'var(--foreground)',
    fontSize: 12,
    fontFamily: 'var(--font-mono, ui-monospace, monospace)',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere',
    display: 'block',
    lineHeight: 1.6,
};

const ghostBtn: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '6px 12px',
    background: 'var(--card-bg)',
    color: 'var(--foreground-secondary)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 7,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    transition: 'all .12s ease',
    lineHeight: 1.4,
    flexShrink: 0,
};

const copiedBtn: CSSProperties = {
    ...ghostBtn,
    background: 'var(--success-subtle)',
    color: 'var(--success)',
    borderColor: 'var(--success-subtle-border)',
};

const langfuseNote: CSSProperties = {
    fontSize: 12,
    lineHeight: 1.6,
    color: 'var(--foreground-secondary)',
    padding: '0 2px',
};
