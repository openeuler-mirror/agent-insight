import { createUiError } from '../../i18n/client-message';
import { requestJson, requestResponse } from './json-request';

export type InstallerPlatform = 'linux' | 'macos' | 'windows';
export const installerVariants = {
  standard: { label: 'web.labels.client-install.pickFramework', platforms: ['linux', 'macos', 'windows'] },
  auto: { label: 'web.labels.client-install.pickInTerminal', platforms: ['linux', 'macos', 'windows'] },
  codex: { label: 'Codex', platforms: ['linux', 'macos', 'windows'], frameworks: ['codex'] },
  'deepseek-harness': { label: 'DeepSeek Harness', platforms: ['linux', 'macos'], frameworks: ['deepseek-harness'] },
  'goal-plus': { label: 'Goal Plus', platforms: ['linux', 'macos', 'windows'] },
  'mcts-xgovernor': { label: 'MCTS（xGovernor）', platforms: ['linux', 'macos'], frameworks: ['mcts-xgovernor'] },
  'pi-agent': { label: 'Pi Agent', platforms: ['linux', 'macos', 'windows'], frameworks: ['pi-agent'] },
  'ras-client': { label: 'web.labels.client-install.persistentClient', platforms: ['linux', 'macos'] },
} satisfies Record<string, { label: string; platforms: InstallerPlatform[]; frameworks?: string[] }>;
export type InstallerVariant = keyof typeof installerVariants;

export const supportedFrameworks = {
  opencode: 'OpenCode', openclaw: 'OpenClaw', claude: 'Claude Code', codeagent: 'CodeAgent',
  hermes: 'Hermes', xiaoo: 'xiaoO', jiuwen: 'JiuwenSwarm', llamaindex: 'LlamaIndex', qoder: 'Qoder',
  trae: 'Trae IDE', actrail: 'AcTrail', 'pi-agent': 'Pi Agent', qwencode: 'Qwen Code', codex: 'Codex',
  'deepseek-harness': 'DeepSeek Harness', qwenpaw: 'QwenPaw', 'mcts-xgovernor': 'MCTS（xGovernor）',
  workbuddy: 'WorkBuddy', dify: 'Dify',
};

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
  'goal-plus.assets': { label: 'web.labels.client-install.goalPlusCollector', files: ['goal-plus-collector.zip'] },
  'hermes-plugin': { label: 'web.labels.client-install.hermesPlugin', filename: 'hermes-plugin.py' },
  'jiuwen-extension': { label: 'web.labels.client-install.jiuwenExtension', filename: 'extension.py' },
  'llamaindex-collector': { label: 'web.labels.client-install.llamaIndexCollector', filename: 'agent-insight-llamaindex.zip' },
  'mcts-xgovernor.assets': { label: 'web.labels.client-install.xGovernorCollector', files: ['mcts-xgovernor-collector.zip'] },
  'openclaw-watcher': { label: 'web.labels.client-install.openClawWatcher', filename: 'openclaw-watcher.js' },
  opencode: { label: 'web.labels.client-install.openCodeCollector', filename: 'opencode-collector.js' },
  'opencode-commands.si-optimizer': { label: 'web.labels.client-install.openCodeOptimize', filename: 'si-optimizer.md' },
  'opencode-offline-fix': { label: 'web.labels.client-install.openCodeOffline', filename: 'opencode-offline-fix.sh' },
  'opencode-tui': { label: 'web.labels.client-install.openCodeTerminal', filename: 'opencode-tui.ts' },
  'opencode-uploader': { label: 'web.labels.client-install.openCodeUploader', filename: 'opencode-uploader.js' },
  'pi-agent.assets': { label: 'web.labels.client-install.piCollector', files: [
    'pi-agent-bundle.zip', 'package.json', 'pi-agent-insight.ts', 'pi-trace-core.cjs', 'self-check.cjs', 'uninstall.cjs',
    'install.cjs', 'trace-transport.cjs', 'install-modules.cjs', 'pi-trace-helpers.cjs', 'collaboration-transport.cjs',
  ] },
  'qoder-desktop-vsix': { label: 'web.labels.client-install.qoderDesktop', filename: 'agent-insight-qoder.vsix' },
  'qoder-jetbrains-plugin': { label: 'web.labels.client-install.qoderJetBrains', filename: 'agent-insight-qoder-jetbrains.zip' },
  'qwencode-collector': { label: 'web.labels.client-install.qwenCode', files: ['configure.mjs', 'install.mjs'] },
  'qwenpaw-collector': { label: 'web.labels.client-install.qwenPaw', filename: 'agent-insight-qwenpaw.zip' },
  trae: { label: 'web.labels.client-install.trae', filename: 'agent-insight-trae-collector.vsix' },
  'workbuddy-collector': { label: 'web.labels.client-install.workBuddy', files: [
    'workbuddy_setup.mjs', 'collector.mjs', 'session-registry.mjs', 'mapper.cjs', 'sdk-log.cjs', 'trace-transport.cjs',
  ] },
} satisfies Record<string, InstallAsset>;
export type InstallAssetKey = keyof typeof installAssets;

export function langfuseTraceConfig(origin: string, projectId: string) {
  const base = `${origin.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(projectId)}/observation/langfuse`;
  return {
    base,
    traceEndpoint: base + '/api/public/otel/v1/traces',
    environment: [
      `LANGFUSE_BASE_URL=${base}`,
      'LANGFUSE_PUBLIC_KEY=<ACCOUNT_USERNAME>',
      'LANGFUSE_SECRET_KEY=<ACCOUNT_API_KEY>',
      'LANGFUSE_OTEL_COMPRESSION=none',
    ].join('\n'),
  };
}

const octets = 'application/octet-stream';
const assetMime = new Set([
  octets, 'application/zip', 'application/gzip', 'application/x-gzip', 'application/x-tar',
  'application/json', 'application/yaml', 'application/x-yaml', 'application/xml', 'application/javascript',
  'text/plain', 'text/javascript', 'text/x-python', 'text/x-shellscript', 'text/markdown', 'text/yaml',
]);

export function createClientInstallApi(transport: typeof fetch = fetch, protocol = globalThis.location?.protocol) {
  async function blob(path: string, accepted: Set<string>, signal?: AbortSignal): Promise<Blob> {
    const response = await requestResponse(transport, path, signal);
    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!contentType || !accepted.has(contentType)) {
      throw createUiError("web.errors.clientInstall.installerFormat", "WEB_INSTALLER_FORMAT");
    }
    return response.blob().catch(error => {
      if (signal?.aborted) throw error;
      throw createUiError("web.errors.clientInstall.installerDownload", "WEB_INSTALLER_DOWNLOAD");
    });
  }

  function downloadVariant(variant: InstallerVariant, platform: InstallerPlatform, frameworks: readonly string[], signal?: AbortSignal) {
    const supported: InstallerPlatform[] = installerVariants[variant].platforms;
    if (!supported.includes(platform) || (platform === 'windows' && frameworks.some(item => item === 'dify' || item === 'mcts-xgovernor'))) {
      throw createUiError("web.errors.clientInstall.installerPlatformUnsupported", "WEB_INSTALLER_PLATFORM_UNSUPPORTED");
    }
    const parameters = new URLSearchParams({ platform });
    if ((variant === 'standard' || variant === 'auto') && frameworks.length) parameters.set('frameworks', frameworks.join(','));
    return blob(`/v1/platform/installers/${variant}?${parameters}`, new Set([octets]), signal);
  }

  return {
    download: (platform: InstallerPlatform, frameworks: readonly string[], signal?: AbortSignal) =>
      downloadVariant('standard', platform, frameworks, signal),
    downloadVariant,
    async downloadAsset(key: InstallAssetKey, file?: string, signal?: AbortSignal) {
      const asset: InstallAsset | undefined = Object.hasOwn(installAssets, key) ? installAssets[key] : undefined;
      if (!asset || (asset.files ? !file || !asset.files.includes(file) : file !== undefined)) {
        throw createUiError("web.errors.clientInstall.unknownInstallAsset", "WEB_UNKNOWN_INSTALL_ASSET");
      }
      const parameters = file ? '?' + new URLSearchParams({ file }) : '';
      return blob(`/v1/platform/install-assets/${key}${parameters}`, assetMime, signal);
    },
    async enrollmentToken(platform: 'linux' | 'macos', signal?: AbortSignal) {
      if (protocol !== 'https:') throw createUiError("web.errors.clientInstall.httpsRequired", "WEB_HTTPS_REQUIRED");
      const response = await requestResponse(transport, '/v1/platform/reliability/install-tokens', signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform }),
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
