import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { connectionFile, directoryFile, resolveTraeHome, scopedSpool, setupConnection } from './connection'

declare const __TRAE_VSIX__: string

function installExtension(vsix: string, environment: NodeJS.ProcessEnv): string {
  const explicit = process.env.AGENT_INSIGHT_TRAE_CLI
  for (const cli of explicit ? [explicit] : ['trae-cn', 'trae']) {
    const args = ['--install-extension', vsix, '--force']
    if (process.env.AGENT_INSIGHT_TRAE_USER_DATA_DIR) args.push('--user-data-dir', process.env.AGENT_INSIGHT_TRAE_USER_DATA_DIR)
    if (process.env.AGENT_INSIGHT_TRAE_EXTENSIONS_DIR) args.push('--extensions-dir', process.env.AGENT_INSIGHT_TRAE_EXTENSIONS_DIR)
    const run = spawnSync(cli, args, { env: environment, stdio: 'inherit' })
    if (run.status === 0) return cli
    if (run.error?.code !== 'ENOENT') throw new Error('Trae IDE could not install the collector VSIX.')
  }
  throw new Error('Install Trae IDE and make its trae-cn or trae command available on PATH.')
}

function saveSettings(target: string, value: object) {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  const staged = target + '.' + process.pid + '.tmp'
  try {
    writeFileSync(staged, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(staged, target)
  } finally {
    rmSync(staged, { force: true })
  }
}

function install() {
  const connection = setupConnection(process.env)
  if (!connection) throw new Error('A valid Agent Insight project endpoint and reporting key are required.')
  const environment = { ...process.env }
  delete environment.AGENT_INSIGHT_CAPTURE_TOKEN
  delete environment.AGENT_INSIGHT_API_KEY
  const temporary = mkdtempSync(join(tmpdir(), 'agent-insight-trae-'))
  try {
    const vsix = join(temporary, 'agent-insight-trae-collector.vsix')
    writeFileSync(vsix, Buffer.from(__TRAE_VSIX__, 'base64'), { mode: 0o600 })
    const unpack = spawnSync('python3', ['-I', '-m', 'zipfile', '-e', vsix, temporary], { env: environment, stdio: 'inherit' })
    if (unpack.status !== 0) throw new Error('Python 3 is required to deploy the Trae Hook files.')
    const cli = installExtension(vsix, environment)
    const hookConfig = process.env.AGENT_INSIGHT_TRAE_CONFIG_DIR ||
      join(homedir(), basename(cli) === 'trae' ? '.trae' : '.trae-cn')
    const home = resolveTraeHome(homedir(), hookConfig, process.env.AGENT_INSIGHT_HOME)
    const hook = spawnSync('bash', [join(temporary, 'extension', 'setup.sh')], {
      env: { ...environment, AGENT_INSIGHT_HOME: home, AGENT_INSIGHT_TRAE_CONFIG_DIR: hookConfig,
        AGENT_INSIGHT_TRAE_SETUP_SPOOL: scopedSpool(home, connection) },
      stdio: 'inherit',
    })
    if (hook.status !== 0) throw new Error('The Trae Hook configuration could not be installed.')
    saveSettings(join(home, connectionFile), connection)
    saveSettings(join(hookConfig, directoryFile), { directory: home })
    process.stdout.write('Trae IDE collector configured. Enable Global Hooks and local automatic execution in Trae, then restart it.\n')
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

try {
  install()
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : 'Trae collector installation failed.') + '\n')
  process.exitCode = 1
}
