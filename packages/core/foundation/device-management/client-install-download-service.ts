import type { CallContext } from '../common/context/call-context';

export type InstallerPlatform = 'linux' | 'macos' | 'windows';
export type InstallerVariant = 'standard' | 'auto' | 'codex' | 'deepseek-harness' |
  'mcts-xgovernor' | 'pi-agent' | 'ras-client';

export interface InstallerSelection {
  variant: InstallerVariant;
  platform: InstallerPlatform;
  frameworks: readonly string[];
  /** Overrides version detection on the device. */
  opencodeMajor?: '1' | '2';
  /** Enables the local model gateway for OpenCode during installation. */
  modelProxy?: 'enable';
}

export interface InstallDownload {
  filename: string;
  mediaType: string;
  bytes: Buffer;
}

export interface ClientInstallDownloadService {
  openHarborRuntime?(context: CallContext, file: string | undefined): Promise<{
    filename: string; size: number; sha256: string; stream: AsyncIterable<Uint8Array>;
  }>;
  getInstaller(context: CallContext, selection: InstallerSelection): Promise<InstallDownload>;
  getAsset(context: CallContext, selection: { key: string; file?: string }): Promise<InstallDownload>;
  listFrameworks?(platform: InstallerPlatform): Promise<readonly string[]>;
}

export interface PersonalInstallService {
  available(context: CallContext): Promise<{
    frameworks: { linux: readonly string[]; macos?: readonly string[]; windows: readonly string[] };
    autoGen?: { filename: string };
  }>;
  installer(context: CallContext, selection: InstallerSelection, key: string): Promise<InstallDownload>;
}
