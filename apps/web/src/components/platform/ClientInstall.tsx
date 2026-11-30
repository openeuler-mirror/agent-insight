'use client';

import { useI18n } from '@/i18n/provider';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import {
  createClientInstallApi, installAssets, installerVariants, langfuseTraceConfig, supportedFrameworks,
  type InstallAsset, type InstallAssetKey, type InstallerPlatform, type InstallerVariant,
} from '@/lib/api/client-install';

const api = createClientInstallApi();
const platformLabels = { linux: 'Linux / WSL', macos: 'macOS', windows: 'Windows PowerShell' };
const selectClass = 'mt-1 block h-9 rounded-md border border-input bg-background px-2';
const quoteForBash = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";

function CopyText({ value, label }: { value: string; label: string }) {
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  return (
    <div className="space-y-2">
      <pre className="overflow-auto rounded-md border border-border bg-background-secondary p-3">{value}</pre>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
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
  const [result, setResult] = useState<{ installToken: string; expiresAt: string }>();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function create() {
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
      request.current = null;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-md border border-border p-3">
      <h3 className="font-medium">{t('platform.clientInstall.deviceEnrollmentToken')}</h3>
      <p className="text-foreground-muted">{t('platform.clientInstall.useTheTokenOnceBeforeItExpiresTo')}</p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void create()}>{busy ? t('platform.clientInstall.generating') : t('platform.clientInstall.generateEnrollmentToken')}</Button>
      {error !== undefined && <p role="alert" className="break-words text-error">{errorMessage(error)}</p>}
      {result && (
        <div className="space-y-2">
          <p className="text-foreground-muted">{t('platform.clientInstall.expiresAt') + ' '}<time dateTime={result.expiresAt}>{new Date(result.expiresAt).toLocaleString(localeTag)}</time></p>
          <Button type="button" size="sm" variant="outline" onClick={() => setVisible(value => !value)}>{visible ? t('platform.clientInstall.hideToken') : t('platform.clientInstall.showToken')}</Button>
          {visible && <CopyText key={result.expiresAt} value={result.installToken} label={t('platform.clientInstall.copyEnrollmentToken')} />}
        </div>
      )}
    </section>
  );
}

export function ClientInstall({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [platform, setPlatform] = useState<InstallerPlatform>('linux');
  const [variant, setVariant] = useState<InstallerVariant>('standard');
  const [frameworks, setFrameworks] = useState(['opencode']);
  const [difyAddress, setDifyAddress] = useState('');
  const [mctsRepository, setMctsRepository] = useState('');
  const [assetKey, setAssetKey] = useState<InstallAssetKey>('bundle');
  const [file, setFile] = useState('ras');
  const [origin, setOrigin] = useState('');
  const [identity, setIdentity] = useState<{ principalId: string; projectId: string }>();
  const [identityError, setIdentityError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    setOrigin(window.location.origin);
    api.identity(projectId, controller.signal).then(value => {
      if (!controller.signal.aborted) setIdentity(value);
    }, failure => {
      if (!controller.signal.aborted) setIdentityError(failure);
    });
    return () => controller.abort();
  }, [projectId]);

  const installer = installerVariants[variant];
  const allowsSelection = variant === 'standard' || variant === 'auto';
  const selected = allowsSelection ? frameworks : 'frameworks' in installer ? installer.frameworks : [];
  const osOptions = eligiblePlatforms(variant, selected);
  const endpoint = `${origin}/v1/projects/${encodeURIComponent(projectId)}/observation/traces`;
  const langfuse = origin ? langfuseTraceConfig(origin, projectId) : undefined;
  const isDify = selected.includes('dify');
  const isMcts = selected.includes('mcts-xgovernor');
  const needsEnrollment = variant === 'ras-client' && platform !== 'windows';
  const validDify = !difyAddress || (URL.canParse(difyAddress.trim()) && (() => {
    const target = new URL(difyAddress.trim());
    return /^https?:\/\//.test(difyAddress.trim()) && !target.username && !target.password && !target.search && !target.hash &&
      !/[\x00-\x1f\x7f]/.test(difyAddress);
  })());
  const validMcts = !isMcts || (mctsRepository.trim().startsWith('/') && !/[\x00-\x1f\x7f]/.test(mctsRepository));
  const filename = `agent-insight-${variant}-setup.${platform === 'windows' ? 'ps1' : 'sh'}`;
  const asset: InstallAsset = installAssets[assetKey];
  const assetFilename = assetKey === 'bundle' ? `agent-insight-${file}.tar.gz` : asset.filename ?? file;
  const flags = [
    ...(isMcts && validMcts ? [`AGENT_INSIGHT_MCTS_REPO_DIR=${quoteForBash(mctsRepository.trim())}`] : []),
    ...(isDify && validDify && difyAddress ? [`AGENT_INSIGHT_DIFY_ENDPOINT=${quoteForBash(difyAddress.trim())}`] : []),
  ].join(' ');
  const command = needsEnrollment
    ? `read -rs AGENT_INSIGHT_INSTALL_TOKEN\nbash ${filename} --token "$AGENT_INSIGHT_INSTALL_TOKEN"\nunset AGENT_INSIGHT_INSTALL_TOKEN`
    : platform === 'windows' ? '.\\' + filename : `${flags ? flags + ' ' : ''}bash ${filename}`;

  async function download(target: 'script' | 'asset') {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const artifact = target === 'script' ? await api.downloadVariant(variant, platform, selected, controller.signal)
        : await api.downloadAsset(assetKey, asset.files ? file : undefined, controller.signal);
      if (!controller.signal.aborted) saveFile(artifact, target === 'script' ? filename : assetFilename);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function chooseVariant(next: InstallerVariant) {
    setVariant(next);
    const nextFrameworks = next === 'auto' ? [] : next === 'standard' && !frameworks.length ? ['opencode'] : frameworks;
    setFrameworks(nextFrameworks);
    const template = installerVariants[next];
    const nextSelection = next === 'auto' || next === 'standard' ? nextFrameworks : 'frameworks' in template ? template.frameworks : [];
    const options = eligiblePlatforms(next, nextSelection);
    if (!options.includes(platform)) setPlatform(options[0]);
  }

  return (
    <div className="max-w-4xl space-y-7 text-sm">
      <section className="space-y-2">
        <h2 className="font-semibold">{t('platform.clientInstall.projectConnection')}</h2>
        {identity && <dl className="flex flex-wrap gap-x-4 gap-y-1">
          <div className="flex gap-2"><dt>{t('platform.clientInstall.project')}</dt><dd>{identity.projectId}</dd></div>
          <div className="flex gap-2"><dt>{t('accounts.username')}</dt><dd>{identity.principalId}</dd></div>
        </dl>}
        {identityError !== undefined && <p role="alert" className="break-words text-error">{errorMessage(identityError)}
          {identityError instanceof ApiRequestError && identityError.status === 401 &&
            <> <Link href="/login" className="text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link></>}
        </p>}
        {origin && <p className="break-all text-foreground-muted">{t('platform.clientInstall.platformUrl') + ' '}{origin}</p>}
      </section>
      <section className="space-y-4">
        <h2 className="font-semibold">{t('platform.clientInstall.downloadTheClientInstaller')}</h2>
        <div className="flex flex-wrap gap-3">
          <label className="block font-medium">{t('platform.clientInstall.installationMethod')}<select value={variant} disabled={busy} className={selectClass} onChange={event => chooseVariant(event.target.value as InstallerVariant)}>
              {Object.entries(installerVariants).map(([key, value]) => <option value={key} key={key}>{t(value.label)}</option>)}
            </select>
          </label>
          <label className="block font-medium">{t('platform.clientInstall.operatingSystem')}<select value={platform} disabled={busy} className={selectClass} onChange={event => setPlatform(event.target.value as InstallerPlatform)}>
              {osOptions.map(key => <option key={key} value={key}>{platformLabels[key]}</option>)}
            </select>
          </label>
        </div>
        {allowsSelection && (
          <fieldset disabled={busy}>
            <legend className="font-medium">{t('platform.clientInstall.agentFramework') + ' '}{variant === 'auto' && <span className="font-normal text-foreground-muted">{t('platform.clientInstall.selectInTheTerminal')}</span>}</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {Object.entries(supportedFrameworks).map(([key, label]) => (
                <label className="flex items-center gap-2 rounded-md border border-border p-2" key={key}>
                  <input type="checkbox" checked={frameworks.includes(key)} onChange={event => {
                    const next = event.target.checked ? [...frameworks, key] : frameworks.filter(value => value !== key);
                    setFrameworks(next);
                    const options = eligiblePlatforms(variant, next);
                    if (!options.includes(platform)) setPlatform(options[0]);
                  }} />{label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {isDify && <label className="block space-y-1">
          <span className="font-medium">{t('platform.clientInstall.traceEndpointAccessibleToTheDifyContainer')}</span>
          <Input type="url" value={difyAddress} disabled={busy} aria-invalid={!validDify}
            onChange={event => setDifyAddress(event.target.value)} placeholder={endpoint} />
          <span className="block text-foreground-muted">{t('platform.clientInstall.leaveBlankToUseThisPlatformRunThe')}</span>
          {!validDify && <span role="alert" className="block text-error">{t('platform.clientInstall.enterAnHttpSUrlWithoutCredentialsQuery')}</span>}
        </label>}
        {isMcts && <label className="block space-y-1">
          <span className="font-medium">{t('platform.clientInstall.absolutePathToTheMctsRepositoryOnThe')}</span>
          <Input value={mctsRepository} disabled={busy} aria-invalid={mctsRepository.length > 0 && !validMcts}
            onChange={event => setMctsRepository(event.target.value)} placeholder="/opt/mcts" />
          <span className="block text-foreground-muted">{t('platform.clientInstall.runTheScriptOnTheHostThatRuns')}</span>
        </label>}
        <Button type="button" onClick={() => void download('script')} disabled={busy || (variant === 'standard' && !selected.length)}>
          {busy ? t('platform.clientInstall.downloading') : t('platform.clientInstall.downloadInstallScript')}
        </Button>
        {needsEnrollment && <Enrollment key={platform} platform={platform} />}
        {validDify && validMcts && (
          <div className="space-y-2">
            <p className="text-foreground-muted">{t('platform.clientInstall.openTheDirectoryContainingTheScriptRunThe') + ' '}{needsEnrollment && t('platform.clientInstall.runTheFirstLineThenPasteTheEnrollment')}</p>
            <CopyText key={command} value={command} label={t('platform.clientInstall.copyInstallCommand')} />
          </div>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">{t('platform.clientInstall.installationAssets')}</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label>{t('nav.skillsAsset')}<select value={assetKey} className={selectClass} disabled={busy} onChange={event => {
              const key = event.target.value as InstallAssetKey;
              const next: InstallAsset = installAssets[key];
              setAssetKey(key);
              setFile(next.files?.[0] ?? '');
            }}>
              {Object.entries(installAssets).map(([key, value]) => <option key={key} value={key}>{t(value.label)}</option>)}
            </select>
          </label>
          {asset.files && <label>{t('platform.clientInstall.file')}<select value={file} className={selectClass} disabled={busy} onChange={event => setFile(event.target.value)}>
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
      <section className="space-y-3">
        <h2 className="font-semibold">{t('platform.clientInstall.manualOpentelemetrySetup')}</h2>
        <p className="text-foreground-muted">{t('platform.clientInstall.setTheApplicationOrCollectorSTraceExport')}</p>
        {origin && <CopyText value={`POST ${endpoint}\nContent-Type: application/json\nAuthorization: Bearer <PROJECT_TOKEN>`} label={t('platform.clientInstall.copyIngestionSettings')} />}
        {langfuse && (
          <section className="space-y-2">
            <h3 className="font-medium">{t('platform.clientInstall.langfuseIntegrationForLangchainAndLanggraph')}</h3>
            <p className="text-foreground-muted">{t('platform.clientInstall.setAnAccountWithProjectIngestionAccessAnd')}</p>
            <CopyText value={langfuse.environment} label={t('platform.clientInstall.copyLangfuseEnvironmentVariables')} />
            <p className="break-all text-xs text-foreground-muted">{t('platform.clientInstall.traceEndpoint') + ' '}{langfuse.traceEndpoint}</p>
          </section>
        )}
        <h3 className="font-medium">{t('platform.clientInstall.llamaindexAppRegistration')}</h3>
        <p className="text-foreground-muted">{t('platform.clientInstall.afterInstallingAndConfiguringTheLlamaindexCollectorCall')}</p>
        <CopyText value="import agent_insight_llamaindex; agent_insight_llamaindex.setup()" label={t('platform.clientInstall.copyApplicationRegistrationCode')} />
      </section>
    </div>
  );
}
