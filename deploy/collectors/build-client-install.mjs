import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2] && resolve(process.argv[2]);
if (!output) throw new Error('Pass the client installation artifact output directory.');
if (existsSync(output) && readdirSync(output).length) {
  throw new Error('Choose an empty release directory or a path that does not yet exist.');
}

const collectors = [
  'autogen',
  'codex',
  'deepseek-harness',
  'device-client',
  'hermes',
  'jiuwen',
  'llamaindex',
  'llm-gateway',
  'mcts-xgovernor',
  'native-configs',
  'openclaw',
  'opencode',
  'pi-agent',
  'qoder',
  'qwencode',
  'qwenpaw',
  'trae',
  'workbuddy',
  'xiaoo',
];
const parent = dirname(output);
mkdirSync(parent, { recursive: true });
const staging = mkdtempSync(join(parent, '.' + basename(output) + '-'));
try {
  for (const name of collectors) {
    const script = fileURLToPath(new URL('./build-' + name + '.mjs', import.meta.url));
    execFileSync(process.execPath, [script, staging], { stdio: 'inherit' });
  }
  execFileSync('python3', [fileURLToPath(new URL('./build-harbor-runtime.py', import.meta.url)), staging],
    { stdio: 'inherit' });
  chmodSync(staging, 0o755);
  renameSync(staging, output);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
