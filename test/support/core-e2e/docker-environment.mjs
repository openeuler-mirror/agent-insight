// Read-only diagnostics before dependency installation. Never publish endpoints,
// raw process status, Docker output or environment values from a PR runner.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function defaultSocket() {
  const path = '/var/run/docker.sock';
  try {
    if (!statSync(path).isSocket()) return 'not-socket';
    accessSync(path, constants.W_OK);
    return 'writable';
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    return error.code === 'EACCES' ? 'denied' : 'unknown';
  }
}

export function linuxPermissions(status) {
  const mask = /^CapEff:\s*([0-9a-f]+)$/im.exec(status)?.[1];
  const has = bit => mask ? Boolean(BigInt('0x' + mask) & (1n << BigInt(bit))) : null;
  const seccomp = /^Seccomp:\s*([012])$/m.exec(status)?.[1];
  return {
    // Linux UAPI include/uapi/linux/capability.h. These flags cannot prove DinD works.
    sysAdmin: has(21), netAdmin: has(12),
    seccomp: ['disabled', 'strict', 'filter'][seccomp] ?? 'unknown',
  };
}

function inspect() {
  let status = '';
  try { status = readFileSync('/proc/self/status', 'utf8'); } catch { /* unavailable outside Linux */ }
  const { PATH, DOCKER_HOST } = process.env;
  // As in the API harness, do not inherit any user Docker context or credentials.
  const env = { PATH, HOME: '/nonexistent', DOCKER_HOST };
  const run = (command, args) => spawnSync(command, args, {
    env, timeout: 8000, killSignal: 'SIGKILL', stdio: 'ignore',
  }).status === 0;
  const cli = run('docker', ['--version']);
  return {
    cli, dockerHostSet: Boolean(DOCKER_HOST), defaultSocket: defaultSocket(),
    serverReachable: cli && run('docker', ['version', '--format', '{{.Server.Version}}']),
    dockerdInstalled: run('dockerd', ['--version']),
    root: process.getuid?.() === 0, ...linuxPermissions(status),
  };
}

if (import.meta.main) {
  const directory = process.argv[2];
  const summary = JSON.stringify(inspect(), null, 2);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'docker-environment.json'), summary + '\n');
  console.log(summary);
}
