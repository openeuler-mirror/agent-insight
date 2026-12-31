import { createUiError } from '../../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../../shared/json-request';
import { DEFAULT_PROJECT_ID } from '../../../../../../../../packages/core/foundation/common/context/deployment-project';

export type InstallerPlatform = 'linux' | 'macos' | 'windows';
export type OpenCodeMajor = '1' | '2';
export const installerVariants = {
  standard: { label: 'web.labels.client-install.pickFramework', platforms: ['linux', 'macos', 'windows'] },
  auto: { label: 'web.labels.client-install.pickInTerminal', platforms: ['linux', 'macos', 'windows'] },
  codex: { label: 'Codex', platforms: ['linux', 'macos', 'windows'], frameworks: ['codex'] },
  'deepseek-harness': { label: 'DeepSeek Harness', platforms: ['linux', 'macos'], frameworks: ['deepseek-harness'] },
  'mcts-xgovernor': { label: 'MCTS（xGovernor）', platforms: ['linux', 'macos'], frameworks: ['mcts-xgovernor'] },
  'pi-agent': { label: 'Pi Agent', platforms: ['linux', 'macos', 'windows'], frameworks: ['pi-agent'] },
  'ras-client': { label: 'web.labels.client-install.persistentClient', platforms: ['linux', 'macos'] },
} satisfies Record<string, { label: string; platforms: InstallerPlatform[]; frameworks?: string[] }>;
export type InstallerVariant = keyof typeof installerVariants;

export interface InstallationAccess {
  apiKey: string;
  deviceInstallKey?: string;
  username?: string;
  frameworks?: { linux: string[]; macos?: string[]; windows: string[] };
  autoGen?: { filename: string };
}

const autoGenWheel = /^agent_insight_autogen-([A-Za-z0-9][A-Za-z0-9_.]*?)-py3-none-any\.whl$/;
const shellQuote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
const powershellQuote = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const containsControl = (value: string) => /[\u0000-\u001f\u007f]/u.test(value);

export interface EnrollmentToken {
  installToken: string;
  expiresAt: string;
}

function installerPath(variant: InstallerVariant, platform: InstallerPlatform, frameworks: readonly string[],
  opencodeMajor?: OpenCodeMajor, modelProxy?: boolean) {
  const parameters = new URLSearchParams({ platform });
  if ((variant === 'standard' || variant === 'auto') && frameworks.length) parameters.set('frameworks', frameworks.join(','));
  if (opencodeMajor && (variant === 'auto' && !frameworks.length || frameworks.includes('opencode'))) {
    parameters.set('opencode-major', opencodeMajor);
  }
  if (modelProxy && (variant === 'auto' && !frameworks.length || frameworks.includes('opencode'))) {
    parameters.set('model-proxy', 'enable');
  }
  return `/v1/platform/installers/${variant}?${parameters}`;
}

function windowsInstallCommand(origin: string, variant: InstallerVariant, frameworks: readonly string[], apiKey: string,
  opencodeMajor?: OpenCodeMajor, modelProxy?: boolean) {
  const url = new URL(installerPath(variant, 'windows', frameworks, opencodeMajor, modelProxy), origin).href;
  return `$script = (Invoke-WebRequest -UseBasicParsing -Uri ${powershellQuote(url)} -Headers @{ Authorization = ${powershellQuote('Bearer ' + apiKey)} } -MaximumRedirection 0 -ErrorAction Stop).Content; if ($script -is [byte[]]) { $script = [Text.Encoding]::UTF8.GetString($script) }; & ([ScriptBlock]::Create($script))`;
}

const windowsSetupNotices = {
  dify: 'platform.clientInstall.difyWindowsSetup',
  'mcts-xgovernor': 'platform.clientInstall.mctsWindowsSetup',
} as const;

type OpenCodeInstallOptions = { opencodeMajor?: OpenCodeMajor; modelProxy?: boolean };

export function openCodeInstallOptions(selected: readonly string[], { opencodeMajor, modelProxy }: OpenCodeInstallOptions): OpenCodeInstallOptions {
  return !selected.length || selected.includes('opencode') ? { opencodeMajor, modelProxy } : {};
}

export function integrationInstallCommands(origin: string, selected: readonly string[], apiKey?: string, options: OpenCodeInstallOptions & {
  difyEndpoint?: string;
  mctsRepository?: string;
  frameworks?: InstallationAccess['frameworks'];
  deviceInstallKey?: string;
} = {}): {
  linux?: string;
  windows?: string;
  showWindows: boolean;
  linuxAvailable: boolean;
  macosAvailable: boolean;
  windowsAvailable: boolean;
  windowsMissingFrameworks: string[];
  windowsSetupNoticeKeys: (typeof windowsSetupNotices)[keyof typeof windowsSetupNotices][];
  invalid?: 'dify' | 'mcts';
} {
  if (selected.includes('langchain') || selected.includes('autogen')) {
    return { showWindows: false, linuxAvailable: false, macosAvailable: false, windowsAvailable: false,
      windowsMissingFrameworks: [], windowsSetupNoticeKeys: [] };
  }
  const dify = selected.includes('dify');
  const mcts = selected.includes('mcts-xgovernor');
  const windowsSelection = selected.filter(value => !Object.hasOwn(windowsSetupNotices, value));
  const showWindows = !selected.length || windowsSelection.length > 0;
  const { frameworks, difyEndpoint = '', mctsRepository = '', deviceInstallKey } = options;
  const availableOn = (available: string[]) => available.length > 0 && (!selected.length || selected.some(value => available.includes(value)));
  const linuxAvailable = !frameworks || availableOn(frameworks.linux);
  const macosAvailable = availableOn(frameworks?.macos ?? []);
  const windowsAvailable = showWindows && (!frameworks || availableOn(frameworks.windows));
  const windowsSetupNoticeKeys = [
    ...(dify ? [windowsSetupNotices.dify] : []),
    ...(mcts ? [windowsSetupNotices['mcts-xgovernor']] : []),
  ];
  const windowsMissingFrameworks = frameworks ? selected
    .filter(value => !Object.hasOwn(windowsSetupNotices, value) && !frameworks.windows.includes(value))
    .map(value => installationFrameworkLabels[value as keyof typeof installationFrameworkLabels] ?? value) : [];
  const base = { showWindows, linuxAvailable, macosAvailable, windowsAvailable, windowsMissingFrameworks, windowsSetupNoticeKeys };
  const endpoint = difyEndpoint.trim();
  if (dify && endpoint) {
    const address = URL.canParse(endpoint) ? new URL(endpoint) : undefined;
    if (!address || !/^https?:\/\//u.test(endpoint) || address.username || address.password || address.search || address.hash ||
        !address.pathname.endsWith('/v1/traces')
        || containsControl(difyEndpoint)) return { ...base, invalid: 'dify' };
  }
  const repository = mctsRepository.trim();
  if (mcts && (!repository.startsWith('/') || containsControl(mctsRepository))) return { ...base, invalid: 'mcts' };
  if (!origin) return base;

  const variant = selected.length ? 'standard' : 'auto';
  const { opencodeMajor, modelProxy } = openCodeInstallOptions(selected, options);
  const args = [
    ...(variant === 'auto' ? ['--select'] : selected.length === 1 && selected[0] === 'opencode' ? [] : ['--agents', shellQuote(selected.join(','))]),
    ...(dify && endpoint ? ['--dify-endpoint', shellQuote(endpoint)] : []),
    ...(mcts ? ['--mcts-repo', shellQuote(repository)] : []),
    ...(opencodeMajor ? ['--opencode-major', shellQuote(opencodeMajor)] : []),
    ...(modelProxy ? ['--model-proxy', shellQuote('enable')] : []),
  ];
  const credential = deviceInstallKey ? '--install-key ' + shellQuote(deviceInstallKey)
    : apiKey && '--key ' + shellQuote(apiKey);
  return {
    ...base,
    linux: (linuxAvailable || macosAvailable) && credential
      ? `curl -fsS ${shellQuote(new URL('/install', origin).href)} | bash -s -- ${[credential, ...args].join(' ')}` : undefined,
    windows: windowsAvailable && apiKey ? windowsInstallCommand(origin, variant, windowsSelection, apiKey, opencodeMajor, modelProxy) : undefined,
  };
}

export function autoGenPackageCommands(origin: string, filename: string, apiKey?: string) {
  const version = autoGenWheel.exec(filename)?.[1];
  if (!origin || !apiKey || !version) return undefined;
  const query = new URLSearchParams({ file: filename });
  const url = new URL('/v1/platform/install-assets/autogen-package?' + query, origin).href;
  const download = `curl -fsS -H ${shellQuote('Authorization: Bearer ' + apiKey)} ${shellQuote(url)} -o ${shellQuote(filename)}`;
  const packageFile = shellQuote('./' + filename);
  return {
    version,
    install: `${download} && python -m pip install ${packageFile}`,
    refresh: `${download} && python -m pip install --force-reinstall --no-deps --no-cache-dir ${packageFile} && python -m pip check`,
  };
}

export const supportedFrameworks = {
  opencode: 'OpenCode', openclaw: 'OpenClaw', claude: 'Claude Code', codeagent: 'CodeAgent',
  hermes: 'Hermes', xiaoo: 'xiaoO', jiuwen: 'JiuwenSwarm', llamaindex: 'LlamaIndex', qoder: 'Qoder CN product family',
  trae: 'Trae IDE', actrail: 'AcTrail', 'pi-agent': 'Pi Agent', qwencode: 'Qwen Code', codex: 'Codex',
  'deepseek-harness': 'DeepSeek Harness', qwenpaw: 'QwenPaw', 'mcts-xgovernor': 'MCTS (xGovernor)',
  workbuddy: 'WorkBuddy', dify: 'Dify',
};

export const installationFrameworkLabels = {
  ...supportedFrameworks, llamaindex: 'LlamaIndex Trace Collector', langchain: 'LangChain / LangGraph', autogen: 'AutoGen',
};

export function isPythonSetup(value: string) {
  return value === 'langchain' || value === 'llamaindex' || value === 'autogen';
}

export function toggleInstallFramework(selected: readonly string[], value: string) {
  if (selected.includes(value)) return selected.filter(framework => framework !== value);
  if (isPythonSetup(value) || selected.some(isPythonSetup)) return [value];
  return [...selected, value];
}

const collectorChannels = {
  traces: ['otlp/v1/traces', 'platform.clientInstall.collectorTraces'],
  logs: ['otlp/v1/logs', 'platform.clientInstall.collectorLogs'],
  metrics: ['otlp/v1/metrics', 'platform.clientInstall.collectorMetrics'],
} as const;
type CollectorChannel = keyof typeof collectorChannels;

const collectorFrameworks: Record<keyof typeof installationFrameworkLabels, readonly CollectorChannel[]> = {
  opencode: ['traces'], openclaw: ['traces'], claude: ['logs'], codeagent: ['logs'],
  hermes: ['traces'], xiaoo: ['traces'], jiuwen: ['traces'], llamaindex: ['traces'], langchain: ['traces'], autogen: ['traces'], qoder: ['traces'],
  trae: ['traces'], actrail: ['traces'], 'pi-agent': ['traces'],
  qwencode: ['traces', 'logs'], codex: ['traces'], 'deepseek-harness': ['logs'], qwenpaw: ['traces'],
  'mcts-xgovernor': ['traces', 'logs'], workbuddy: ['traces'], dify: ['traces', 'metrics'],
};

export function collectorReportingTargets(origin: string, projectId: string, selected: readonly string[]) {
  const base = `${origin.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(projectId)}/observation/`;
  const frameworks = [...new Set(selected)].filter((key): key is keyof typeof collectorFrameworks =>
    Object.hasOwn(collectorFrameworks, key));
  return (Object.keys(collectorChannels) as CollectorChannel[]).flatMap(key => {
    const applicable = frameworks.filter(framework => collectorFrameworks[framework].includes(key));
    const [path, label] = collectorChannels[key];
    return applicable.length ? [{ key, label, url: base + path, frameworks: applicable }] : [];
  });
}

export interface InstallAsset {
  label: string;
  filename?: string;
  files?: readonly string[];
}

export const installAssets = {
  bundle: { label: 'web.labels.client-install.offlineBundle', files: ['ras', 'client'] },
  claude: { label: 'web.labels.client-install.claudeCollector', filename: 'claude-collector.js' },
  'claude-context-uploader': { label: 'web.labels.client-install.claudeUploader', filename: 'claude-context-uploader.js' },
  'codex.assets': { label: 'web.labels.client-install.codexCollector', files: [
    'codex-collector-bundle.zip', 'install-modules.cjs', 'trace-transport.cjs', 'codex-trace-core.cjs', 'config-core.cjs',
    'hook-handler.cjs', 'relay.cjs', 'install.cjs', 'uninstall.cjs', 'self-check.cjs', 'build-vsix.cjs',
    'extension-package.json', 'extension.cjs', 'ide-trace-core.cjs', 'extension.vsixmanifest', 'Content_Types.xml',
  ] },
  'deepseek-harness.assets': { label: 'web.labels.client-install.harnessPlugin', files: [
    'package.json', 'index.js', 'cordis.patch.yml', 'process-lock.mjs',
    'dsh-context-source.mjs', 'dsh-context-details.mjs', 'replay-compat.mjs',
  ] },
  'example-messages': { label: 'web.labels.client-install.exampleMessages', filename: 'example-messages.json' },
  'hermes-plugin': { label: 'web.labels.client-install.hermesPlugin', filename: 'hermes-plugin.py' },
  'jiuwen-extension': { label: 'web.labels.client-install.jiuwenExtension', filename: 'extension.py' },
  'llamaindex-collector': { label: 'web.labels.client-install.llamaIndexCollector', filename: 'agent-insight-llamaindex.zip' },
  'mcts-xgovernor.assets': { label: 'web.labels.client-install.xGovernorCollector', files: ['mcts-xgovernor-collector.zip'] },
  'openclaw-watcher': { label: 'web.labels.client-install.openClawWatcher', filename: 'openclaw-watcher.js' },
  opencode: { label: 'web.labels.client-install.openCodeCollector', filename: 'opencode-collector.js' },
  'opencode-commands.si-optimizer': { label: 'web.labels.client-install.openCodeOptimize', filename: 'si-optimizer.md' },
  'opencode-offline-fix': { label: 'web.labels.client-install.openCodeOffline', filename: 'opencode-offline-fix.sh' },
  'opencode-tui': { label: 'web.labels.client-install.openCodeTerminal', filename: 'opencode-tui.ts' },
  'opencode-uploader': { label: 'web.labels.client-install.openCodeUploader', filename: 'opencode-uploader.cjs' },
  'pi-agent.assets': { label: 'web.labels.client-install.piCollector', files: [
    'pi-agent-bundle.zip', 'package.json', 'pi-agent-insight.ts', 'pi-trace-core.cjs', 'self-check.cjs', 'uninstall.cjs',
    'install.cjs', 'trace-transport.cjs', 'install-modules.cjs', 'pi-trace-helpers.cjs',
  ] },
  'qoder-desktop-vsix': { label: 'web.labels.client-install.qoderDesktop', filename: 'agent-insight-qoder.vsix' },
  'qoder-jetbrains-plugin': { label: 'web.labels.client-install.qoderJetBrains', filename: 'agent-insight-qoder-jetbrains.zip' },
  'qwencode-collector': { label: 'web.labels.client-install.qwenCode', files: ['configure.mjs', 'install.mjs'] },
  'qwenpaw-collector': { label: 'web.labels.client-install.qwenPaw', filename: 'agent-insight-qwenpaw.zip' },
  trae: { label: 'web.labels.client-install.trae', filename: 'agent-insight-trae-collector.vsix' },
  'workbuddy-collector': { label: 'web.labels.client-install.workBuddy', files: [
    'workbuddy_setup.mjs', 'collector.mjs', 'session-registry.mjs', 'mapper.cjs', 'sdk-log.cjs', 'trace-transport.cjs',
  ] },
  'xiaoo-collector': { label: 'web.labels.client-install.xiaooCollector', filename: 'xiaoo-collector.py' },
} satisfies Record<string, InstallAsset>;
export type InstallAssetKey = keyof typeof installAssets;

export function otlpExporterConfig(origin: string, projectId: string) {
  const base = `${origin.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(projectId)}/observation/otlp`;
  const traceEndpoint = base + '/v1/traces';
  const metricsEndpoint = base + '/v1/metrics';
  const token = 'replace-with-personal-api-key';
  return {
    traceEndpoint,
    environment: [
      'OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf',
      `OTEL_EXPORTER_OTLP_ENDPOINT=${base}`,
      `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20${token}`,
    ].join('\n'),
    openCodeEnvironment: [
      `AGENT_INSIGHT_PLATFORM_URL=${origin.replace(/\/$/, '')}`,
      ...(projectId === DEFAULT_PROJECT_ID ? [] : [`PROJECT_ID=${projectId}`]),
      `AGENT_INSIGHT_CAPTURE_TOKEN=${token}`,
    ].join('\n'),
    xiaooEnvironment: [
      `AGENT_INSIGHT_OTLP_TRACES_URL=${traceEndpoint}`,
      `AGENT_INSIGHT_CAPTURE_TOKEN=${token}`,
    ].join('\n'),
    claudeEnvironment: [
      'CLAUDE_CODE_ENABLE_TELEMETRY=1',
      'OTEL_LOGS_EXPORTER=otlp',
      'OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/protobuf',
      `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=${base}/v1/logs`,
      `OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ${token}"`,
    ].join('\n'),
    difyEnvironment: [
      'ENABLE_OTEL=true',
      'OTEL_EXPORTER_TYPE=otlp',
      'OTEL_EXPORTER_OTLP_PROTOCOL=http',
      `OTLP_BASE_ENDPOINT=${base}`,
      `OTLP_TRACE_ENDPOINT=${traceEndpoint}`,
      `OTLP_METRIC_ENDPOINT=${metricsEndpoint}`,
      `OTLP_API_KEY=${token}`,
    ].join('\n'),
    difyAgentEnvironment: [
      'DIFY_AGENT_TRAJECTORY_ENABLED=true',
      `DIFY_AGENT_TRAJECTORY_OTLP_TRACES_ENDPOINT=${traceEndpoint}`,
      `DIFY_AGENT_TRAJECTORY_OTLP_HEADERS=${JSON.stringify({ Authorization: 'Bearer ' + token })}`,
    ].join('\n'),
  };
}

export function langChainTraceConfig(origin: string, projectId: string, apiKey?: string) {
  const { traceEndpoint } = otlpExporterConfig(origin, projectId);
  return {
    traceEndpoint,
    environment: [
      `AGENT_INSIGHT_PLATFORM_URL=${origin.replace(/\/$/, '')}`,
      `AGENT_INSIGHT_OTLP_TRACES_URL=${traceEndpoint}`,
      `AGENT_INSIGHT_CAPTURE_TOKEN=${apiKey ?? 'replace-with-personal-api-key'}`,
    ].join('\n'),
    code: `import os

from langfuse import Langfuse
from langfuse.langchain import CallbackHandler
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider

framework = os.environ.get("AGENT_INSIGHT_LANGCHAIN_FRAMEWORK", "langchain")
provider = TracerProvider(resource=Resource.create({
    "service.name": framework,
    "agent_insight.framework": framework,
}))
exporter = OTLPSpanExporter(
    endpoint=os.environ["AGENT_INSIGHT_OTLP_TRACES_URL"],
    headers={"Authorization": "Bearer " + os.environ["AGENT_INSIGHT_CAPTURE_TOKEN"]},
)
client = Langfuse(
    public_key="agent-insight",
    secret_key="custom-exporter",
    base_url=os.environ["AGENT_INSIGHT_PLATFORM_URL"],
    tracer_provider=provider,
    span_exporter=exporter,
)
handler = CallbackHandler(public_key="agent-insight")
config = {"callbacks": [handler]}`,
  };
}

const octets = 'application/octet-stream';
const assetMime = new Set([
  octets, 'application/zip', 'application/gzip', 'application/x-gzip', 'application/x-tar',
  'application/json', 'application/yaml', 'application/x-yaml', 'application/xml', 'application/javascript',
  'text/plain', 'text/javascript', 'text/x-python', 'text/x-shellscript', 'text/markdown', 'text/yaml',
]);

export function enrollmentTokenExpired(expiresAt: string, now = Date.now()): boolean {
  const deadline = Date.parse(expiresAt);
  return !Number.isFinite(deadline) || deadline <= now;
}

export function createClientInstallApi(transport: typeof fetch = fetch) {
  async function blob(path: string, accepted: Set<string>, signal?: AbortSignal, apiKey?: string): Promise<Blob> {
    const response = await requestResponse(transport, path, signal, apiKey ? { headers: { Authorization: 'Bearer ' + apiKey } } : undefined);
    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!contentType || !accepted.has(contentType)) {
      throw createUiError("web.errors.clientInstall.installerFormat", "WEB_INSTALLER_FORMAT");
    }
    return response.blob().catch(error => {
      if (signal?.aborted) throw error;
      throw createUiError("web.errors.clientInstall.installerDownload", "WEB_INSTALLER_DOWNLOAD");
    });
  }

  function downloadVariant(variant: InstallerVariant, platform: InstallerPlatform, frameworks: readonly string[], signal?: AbortSignal,
    apiKey?: string, selection: OpenCodeInstallOptions = {}) {
    const supported: InstallerPlatform[] = installerVariants[variant].platforms;
    if (!supported.includes(platform) || (platform === 'windows' && frameworks.some(item => item === 'dify' || item === 'mcts-xgovernor'))) {
      throw createUiError("web.errors.clientInstall.installerPlatformUnsupported", "WEB_INSTALLER_PLATFORM_UNSUPPORTED");
    }
    return blob(installerPath(variant, platform, frameworks, selection.opencodeMajor, selection.modelProxy),
      new Set([octets]), signal, variant === 'ras-client' ? undefined : apiKey);
  }

  async function readInstallationAccess(variant: InstallerVariant, platform: InstallerPlatform, selected: readonly string[], signal?: AbortSignal): Promise<InstallationAccess> {
    const response = await requestResponse(transport, installerPath(variant, platform, selected), signal, { method: 'POST' });
    const result = await response.json().catch(() => undefined) as Partial<InstallationAccess> | undefined;
    if (typeof result?.apiKey !== 'string' || !/^aic1_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(result.apiKey)) {
      throw createUiError("web.errors.clientInstall.apiResponseError", "WEB_API_RESPONSE_ERROR");
    }
    const { apiKey, deviceInstallKey, username, frameworks, autoGen } = result;
    const selection = Array.isArray(frameworks?.linux) && frameworks.linux.every(value => typeof value === 'string') &&
      Array.isArray(frameworks.windows) && frameworks.windows.every(value => typeof value === 'string') ? {
        linux: frameworks.linux, windows: frameworks.windows,
        ...(Array.isArray(frameworks.macos) && frameworks.macos.every(value => typeof value === 'string') ? { macos: frameworks.macos } : {}),
      } : undefined;
    return {
      apiKey,
      ...(typeof deviceInstallKey === 'string' && /^aii1_[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{43}$/.test(deviceInstallKey) && { deviceInstallKey }),
      ...(typeof username === 'string' && username.trim() && !containsControl(username) && { username }),
      ...(selection && { frameworks: selection }),
      ...(typeof autoGen?.filename === 'string' && autoGenWheel.test(autoGen.filename) && { autoGen: { filename: autoGen.filename } }),
    };
  }

  return {
    download: (platform: InstallerPlatform, frameworks: readonly string[], signal?: AbortSignal) =>
      downloadVariant('standard', platform, frameworks, signal),
    downloadVariant,
    installationAccess: (signal?: AbortSignal) => readInstallationAccess('auto', 'linux', [], signal),
    async installKey(variant: InstallerVariant, platform: InstallerPlatform, frameworks: readonly string[], signal?: AbortSignal) {
      return (await readInstallationAccess(variant, platform, frameworks, signal)).apiKey;
    },
    async downloadAsset(key: InstallAssetKey, file?: string, signal?: AbortSignal) {
      const asset: InstallAsset | undefined = Object.hasOwn(installAssets, key) ? installAssets[key] : undefined;
      if (!asset || (asset.files ? !file || !asset.files.includes(file) : file !== undefined)) {
        throw createUiError("web.errors.clientInstall.unknownInstallAsset", "WEB_UNKNOWN_INSTALL_ASSET");
      }
      const parameters = file ? '?' + new URLSearchParams({ file }) : '';
      return blob(`/v1/platform/install-assets/${key}${parameters}`, assetMime, signal);
    },
    async enrollmentToken(platform: 'linux' | 'macos', signal?: AbortSignal): Promise<EnrollmentToken> {
      const response = await requestResponse(transport, '/v1/platform/reliability/install-tokens', signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform, installCollectors: true }),
      });
      const data = await response.json().catch(() => undefined);
      if (response.status !== 201 || typeof data?.installToken !== 'string' || !data.installToken ||
          typeof data.expiresAt !== 'string' || !Number.isFinite(Date.parse(data.expiresAt))) {
        throw createUiError("web.errors.clientInstall.apiResponseError", "WEB_API_RESPONSE_ERROR");
      }
      return { installToken: data.installToken as string, expiresAt: data.expiresAt as string };
    },
    async identity(projectId: string, signal?: AbortSignal) {
      const data = await requestJson(transport, `/v1/projects/${encodeURIComponent(projectId)}/access/identity`, signal) as
        { principalId?: string; projectId?: string } | undefined;
      if (typeof data?.principalId !== 'string' || data.projectId !== projectId) {
        throw createUiError("web.errors.clientInstall.apiResponseError.7", "WEB_API_RESPONSE_ERROR");
      }
      return { principalId: data.principalId, projectId: data.projectId };
    },
  };
}
