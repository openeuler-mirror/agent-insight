import type { InstallerPlatform, InstallerSelection, InstallerVariant } from './client-install-download-service';
import { deviceManagementError } from './device-management-input';

const variants: readonly InstallerVariant[] = [
  'standard', 'auto', 'codex', 'deepseek-harness', 'mcts-xgovernor', 'pi-agent', 'ras-client',
];
const windowsVariants: readonly InstallerVariant[] = ['standard', 'auto', 'codex', 'pi-agent'];
const platforms: readonly InstallerPlatform[] = ['linux', 'macos', 'windows'];
export const installerFrameworks = [
  'opencode', 'openclaw', 'claude', 'codeagent', 'hermes', 'xiaoo', 'jiuwen', 'llamaindex', 'qoder',
  'trae', 'actrail', 'pi-agent', 'qwencode', 'codex', 'deepseek-harness', 'qwenpaw', 'mcts-xgovernor', 'workbuddy', 'dify',
] as const;
const frameworks = new Set<string>(installerFrameworks);

function invalid(code: string, message: string): never {
  throw deviceManagementError(code, 'invalid-input', message);
}

export function installerIdentifier(segment: string) {
  let value: string;
  try { value = decodeURIComponent(segment); }
  catch { return invalid('INSTALL_DOWNLOAD_INVALID_KEY', 'Invalid download identifier.'); }
  if (!/^[a-z][a-z0-9_.-]{0,127}$/.test(value)) {
    invalid('INSTALL_DOWNLOAD_INVALID_KEY', 'Invalid download identifier.');
  }
  return value;
}

export function parseInstallerSelection(
  variantInput: string, platformInput: string | undefined, frameworkInput?: string, opencodeMajorInput?: string,
  modelProxyInput?: string,
): InstallerSelection {
  const variant = variants.find(item => item === variantInput);
  const platform = platforms.find(item => item === platformInput);
  if (!variant || !platform || (platform === 'windows' && !windowsVariants.includes(variant))) {
    invalid('INSTALLER_UNSUPPORTED', 'Installer or platform is not supported by this endpoint.');
  }
  const major = opencodeMajorInput?.trim();
  if (major !== undefined && major !== '1' && major !== '2') {
    invalid('INSTALLER_OPENCODE_MAJOR_INVALID', 'OpenCode major version must be 1 or 2.');
  }
  const proxy = modelProxyInput?.trim();
  if (proxy !== undefined && proxy !== 'enable') {
    invalid('INSTALLER_MODEL_PROXY_INVALID', 'Model proxy must be enable when provided.');
  }
  if (variant !== 'standard' && variant !== 'auto') return { variant, platform, frameworks: [] };
  const selected = frameworkInput === undefined ? [] : frameworkInput.split(',');
  if ((variant === 'standard' && !selected.length) || selected.some(key => !frameworks.has(key)) ||
      new Set(selected).size !== selected.length ||
      (platform === 'windows' && selected.some(key => key === 'dify' || key === 'mcts-xgovernor'))) {
    invalid('INSTALLER_FRAMEWORKS_INVALID', 'Select a unique set of supported frameworks for this platform.');
  }
  const opencodeMajor = (variant === 'auto' && !selected.length) || selected.includes('opencode') ? major : undefined;
  const modelProxy = ((variant === 'auto' && !selected.length) || selected.includes('opencode')) && proxy === 'enable'
    ? 'enable' : undefined;
  return { variant, platform, frameworks: selected, ...(opencodeMajor && { opencodeMajor }), ...(modelProxy && { modelProxy }) };
}

export function installAssetFile(file: string | undefined) {
  if (file !== undefined && !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(file)) {
    invalid('INSTALL_ASSET_INVALID_FILE', 'An asset file must be a registered identifier.');
  }
  return file;
}
