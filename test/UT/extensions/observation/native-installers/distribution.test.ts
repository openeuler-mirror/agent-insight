import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

const traceEndpoint = 'http://127.0.0.1:4311/v1/projects/default/observation/otlp/v1/traces';
const token = 'personal-install-test';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'native-installers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const home = join(dir, 'agent home');
  const insight = join(home, 'test insight');
  const output = join(dir, 'distribution');
  mkdirSync(bin);
  mkdirSync(home);
  mkdirSync(output);
  const env = {
    ...process.env,
    HOME: home,
    SHELL: '/bin/bash',
    PATH: bin + ':' + process.env.PATH,
    AGENT_INSIGHT_HOME: insight,
    AGENT_INSIGHT_CAPTURE_TOKEN: token,
    AGENT_INSIGHT_OTLP_TRACES_URL: traceEndpoint,
  };
  const manifestPath = join(output, 'manifest.json');
  const asset = { key: 'existing', path: 'existing.zip' };
  writeFileSync(manifestPath, JSON.stringify({ version: 1, installers: [], assets: [asset] }));
  const build = () => execFileSync(process.execPath, [resolve('deploy/collectors/build-native-configs.mjs'), output]);
  build();
  build();
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(manifest.assets, [asset]);
  assert.deepEqual(manifest.installers.map((row: { platform: string; frameworks: string[] }) =>
    [row.platform, row.frameworks]), [['linux', ['codeagent']], ['macos', ['codeagent']], ['linux', ['actrail']]]);
  const installer = (framework: string) => join(output,
    manifest.installers.find((row: { frameworks: string[] }) => row.frameworks[0] === framework).path);
  return { dir, bin, home, insight, env, installer };
}

test('CodeAgent installation persists scoped OTLP logging and forwards CLI arguments after shell restart', t => {
  const { bin, dir, home, insight, env, installer } = fixture(t);
  writeFileSync(join(bin, 'codeagent'), `#!/usr/bin/env bash
printf '%s\\n' "$CODEAGENT3_ENABLE_TELEMETRY" "$OTEL_EXPORTER_OTLP_LOGS_ENDPOINT" "$OTEL_EXPORTER_OTLP_LOGS_PROTOCOL" "$OTEL_EXPORTER_OTLP_HEADERS" "$@"
`, { mode: 0o700 });
  const previousBin = join(dir, 'previous Agent Insight', 'bin');
  const previousWrapper = join(previousBin, 'codeagent');
  mkdirSync(previousBin, { recursive: true });
  const olderCodeAgent = `#!/usr/bin/env bash
# Agent-Insight CodeAgent executable wrapper
echo "old wrapper ran"
exit 97
`;
  writeFileSync(previousWrapper, olderCodeAgent, { mode: 0o700 });
  const oldEndpointPath = previousBin + ':' + env.PATH;
  writeFileSync(join(home, '.bashrc'), `# keep the original profile
codeagent() {
  _skill_insight_codeagent_load_env
  echo 'x-witty-api-key=legacy'
  return 98
}
`);
  writeFileSync(join(home, '.bash_profile'), '# preserve the Bash login profile\n');
  execFileSync('bash', [installer('codeagent')], { env: { ...env, PATH: oldEndpointPath } });
  execFileSync('bash', [installer('codeagent')], { env: { ...env, PATH: join(insight, 'bin') + ':' + oldEndpointPath } });
  const profile = readFileSync(join(home, '.bashrc'), 'utf8');
  assert.match(profile, /^# keep the original profile/);
  assert.equal(profile.match(/codeagent_otel_env\.sh/g)?.length, 1);
  assert.equal(statSync(join(insight, 'codeagent-otel.conf')).mode & 0o777, 0o600);
  assert.equal(readFileSync(previousWrapper, 'utf8'), olderCodeAgent);
  assert.equal(readFileSync(join(insight, 'codeagent_real_bin'), 'utf8').trim(), join(bin, 'codeagent'));
  assert(!profile.includes(token));
  const command = '. "$HOME/.bashrc"; codeagent "$@"';
  const printed = execFileSync('bash', ['-c', command, 'bash', 'arg with space', '--help'],
    { env: { HOME: home, PATH: oldEndpointPath }, encoding: 'utf8' });
  assert.deepEqual(printed.trim().split('\n'), ['1', traceEndpoint.replace(/traces$/, 'logs'),
    'http/json', 'Authorization=Bearer%20' + token, 'arg with space', '--help']);
  const loginProfile = readFileSync(join(home, '.bash_profile'), 'utf8');
  assert.match(loginProfile, /^# preserve the Bash login profile/);
  assert.equal(loginProfile.match(/codeagent_otel_env\.sh/g)?.length, 1);
  const fromLogin = execFileSync('bash', ['-c', '. "$HOME/.bash_profile"; codeagent "$@"', 'bash', 'arg with space', '--help'],
    { env: { HOME: home, PATH: oldEndpointPath }, encoding: 'utf8' });
  assert.equal(fromLogin, printed);
  const customAlias = execFileSync('bash', ['-c', 'alias codeagent=personal-codeagent; . "$HOME/.bash_profile"; alias codeagent'],
    { env: { HOME: home, PATH: oldEndpointPath }, encoding: 'utf8' });
  assert.match(customAlias, /personal-codeagent/);
});

test('AcTrail installation configures the native exporter and keeps existing unrelated operator settings', t => {
  const { dir, bin, insight, env, installer } = fixture(t);
  const daemon = join(bin, 'actraild');
  const operator = join(dir, 'actraild.conf');
  const plugins = join(dir, 'plugins');
  const plugin = join(plugins, 'otel-http');
  const log = join(dir, 'daemon.log');
  const before = '[agent_invocation]\nenabled = false\ncustom = true\n\n[semantic_retention.l0_llm_call]\nenabled = false\n\n' +
    '[[other.entries]]\nname = "keep-array"\n\n[other]\nvalue = "keep-me"\n';
  mkdirSync(plugin, { recursive: true });
  writeFileSync(operator, before);
  writeFileSync(join(plugin, 'otel-http.plugin.toml'), 'name = "fixture"\n');
  writeFileSync(daemon, `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$ACTRAIL_TEST_LOG"
case "$3 $4" in
  'plugin status') [ -f "$ACTRAIL_TEST_STATE" ] ;;
  'plugin unload') rm -f "$ACTRAIL_TEST_STATE" ;;
  'plugin load')
    if grep -q 'failed-rotation-test' "$8"; then exit 1; fi
    touch "$ACTRAIL_TEST_STATE"
    ;;
esac
`, { mode: 0o700 });
  writeFileSync(join(bin, 'sudo'), '#!/usr/bin/env bash\nexec "$@"\n', { mode: 0o700 });
  const state = join(dir, 'plugin-state');
  const exporter = join(insight, 'actrail', 'otel-http.config.toml');
  mkdirSync(join(insight, 'actrail'), { recursive: true });
  writeFileSync(exporter, 'endpoint = "http://legacy.example/api/ingest/otel/v1/traces"\n');
  writeFileSync(state, '');
  const settings = { ...env, ACTRAILD_BIN: daemon, ACTRAIL_OPERATOR_CONFIG: operator,
    ACTRAIL_PLUGIN_DIR: plugins, ACTRAIL_TEST_LOG: log, ACTRAIL_TEST_STATE: state };
  const result = spawnSync('bash', [installer('actrail')], { env: settings, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const config = readFileSync(exporter, 'utf8');
  assert(config.includes('endpoint = "' + traceEndpoint + '"'));
  assert.match(config, /allow_insecure = true/);
  assert(config.includes('name = "Authorization"\nvalue = "Bearer ' + token + '"'));
  assert.equal(statSync(exporter).mode & 0o777, 0o600);
  const updated = readFileSync(operator, 'utf8');
  assert.match(updated, /\[agent_invocation\]\nenabled = true\ncustom = true/);
  assert(updated.includes('[other]\nvalue = "keep-me"'));
  assert.match(updated, /\[semantic_retention\.l0_llm_call\]/);
  assert(updated.indexOf('request_content = "canonical_blocks"') < updated.indexOf('[[other.entries]]'));
  assert(updated.includes('[[other.entries]]\nname = "keep-array"\n\n[other]'));
  assert.equal(readFileSync(join(insight, 'actrail', 'actraild.conf.before-agent-insight'), 'utf8'), before);
  assert.match(readFileSync(log, 'utf8'), /plugin load .*--instance agent-insight\.otel-http --persist/);
  const reinstall = spawnSync('bash', [installer('actrail')], { env: settings, encoding: 'utf8' });
  assert.equal(reinstall.status, 0, reinstall.stderr || reinstall.stdout);
  const upgradeLog = readFileSync(log, 'utf8');
  assert.equal(upgradeLog.match(/plugin unload .*--instance agent-insight\.otel-http/g)?.length, 1);
  assert.equal(upgradeLog.match(/plugin load .*--instance agent-insight\.otel-http/g)?.length, 1);
  const rotation = spawnSync('bash', [installer('actrail')], {
    env: { ...settings, AGENT_INSIGHT_CAPTURE_TOKEN: 'failed-rotation-test' }, encoding: 'utf8',
  });
  assert.equal(rotation.status, 1);
  assert.equal(readFileSync(exporter, 'utf8'), config);
  assert.equal(readFileSync(operator, 'utf8'), updated);
  assert(statSync(state).isFile());
});
