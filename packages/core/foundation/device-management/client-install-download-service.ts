import type { CallContext } from '../common/context/call-context';

export type InstallerPlatform = 'linux' | 'macos' | 'windows';
export type InstallerVariant = 'standard' | 'auto' | 'codex' | 'deepseek-harness' | 'goal-plus' |
  'mcts-xgovernor' | 'pi-agent' | 'ras-client';

export interface InstallerSelection {
  variant: InstallerVariant;
  platform: InstallerPlatform;
  frameworks: readonly string[];
}

export interface InstallDownload {
  filename: string;
  mediaType: string;
  bytes: Buffer;
}

export interface ClientInstallDownloadService {
  getInstaller(context: CallContext, selection: InstallerSelection): Promise<InstallDownload>;
  getAsset(context: CallContext, selection: { key: string; file?: string }): Promise<InstallDownload>;
}
