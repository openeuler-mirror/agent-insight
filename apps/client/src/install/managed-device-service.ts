import { spawnSync } from 'node:child_process';
import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { writeAtomicFile } from './device-client-files';

type Platform = 'linux' | 'macos';
type Invocation = [node: string, worker: string, configuration: string];
export class DeviceServiceManagerError extends Error {}
const systemdArgument = (argument: string) => '"' + argument.replace(/[\\"]/g, '\\$&').replace(/[%$]/g, '$&$&') + '"';
const xml = (value: string) => value.replace(/[&<>\"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[character]!);

export function renderManagedDeviceService(platform: Platform, name: string, invocation: Invocation, directory: string) {
  if (platform === 'linux') return [
    '[Unit]', 'Description=Agent Insight Device Client',
    '[Service]', 'Type=simple', 'Restart=on-failure', 'RestartSec=5',
    'ExecStart=' + invocation.map(systemdArgument).join(' '),
    '[Install]', 'WantedBy=default.target', '',
  ].join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>Label</key><string>' + xml(name) + '</string>',
    '<key>ProgramArguments</key><array>' + invocation.map(value => '<string>' + xml(value) + '</string>').join('') + '</array>',
    '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer>',
    '<key>StandardOutPath</key><string>' + xml(join(directory, 'device.log')) + '</string>',
    '<key>StandardErrorPath</key><string>' + xml(join(directory, 'device-error.log')) + '</string>',
    '</dict></plist>', '',
  ].join('\n');
}

function manager(executable: string, args: string[], { optional = false, timeout = 15_000, env }:
  { optional?: boolean; timeout?: number; env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync(executable, args, { stdio: 'ignore', timeout, killSignal: 'SIGKILL', env });
  if (!result.error && result.status === 0) return true;
  if (optional && !result.error) return false;
  throw new DeviceServiceManagerError(executable === 'systemctl'
    ? 'Could not start the device with systemd --user. Check the user service manager.'
    : 'Could not start the device with launchd. Run the installer in the logged-in user session.');
}

async function systemdEnvironment() {
  if (process.env.XDG_RUNTIME_DIR || process.env.DBUS_SESSION_BUS_ADDRESS || !process.getuid) return;
  const uid = process.getuid();
  const runtime = '/run/user/' + uid;
  const socket = await lstat(join(runtime, 'systemd', 'private')).catch(() => undefined);
  // Remote shells can lack a session environment even when the user's manager is running.
  if (socket?.isSocket() && socket.uid === uid) return { ...process.env, XDG_RUNTIME_DIR: runtime };
}

async function waitForLaunchAgentRemoval(service: string) {
  const deadline = performance.now() + 10_000;
  let remaining = deadline - performance.now();
  while (remaining > 0) {
    if (!manager('launchctl', ['print', service], { optional: true, timeout: Math.ceil(remaining) })) return;
    remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await delay(Math.min(100, remaining));
    remaining = deadline - performance.now();
  }
  throw new DeviceServiceManagerError('The previous device service did not unload in launchd. Wait for it to exit and retry the installation.');
}

export async function startManagedDeviceService(platform: Platform, scope: string, invocation: Invocation, state: string) {
  if (platform === 'linux') {
    const name = 'agent-insight-device-' + scope + '.service';
    const directory = resolve(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user');
    const path = join(directory, name);
    const env = await systemdEnvironment();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeAtomicFile(path, renderManagedDeviceService(platform, name, invocation, state));
    manager('systemctl', ['--user', 'daemon-reload'], { env });
    manager('systemctl', ['--user', 'enable', path], { env });
    manager('systemctl', ['--user', 'restart', name], { env });
  } else {
    const name = 'com.agent-insight.device.' + scope;
    const folder = join(homedir(), 'Library', 'LaunchAgents');
    const path = join(folder, name + '.plist');
    const domain = 'gui/' + process.getuid?.();
    const service = domain + '/' + name;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeAtomicFile(path, renderManagedDeviceService(platform, name, invocation, state));
    if (manager('launchctl', ['print', service], { optional: true })) {
      manager('launchctl', ['bootout', service]);
      // bootout can return while launchd still has the label registered.
      await waitForLaunchAgentRemoval(service);
    }
    manager('launchctl', ['enable', service]);
    manager('launchctl', ['bootstrap', domain, path]);
  }
}
