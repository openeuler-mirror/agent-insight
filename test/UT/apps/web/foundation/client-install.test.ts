import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import {
  autoGenPackageCommands, collectorReportingTargets, createClientInstallApi, enrollmentTokenExpired, installAssets,
  integrationInstallCommands, installerVariants, langChainTraceConfig, otlpExporterConfig, supportedFrameworks,
  openCodeInstallOptions, toggleInstallFramework,
} from '../../../../../apps/web/src/lib/api/modules/foundation/device-management/client-install';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { openCodeExportSettings } from '../../../../../extensions/observation/agent-runtimes/opencode/export-settings';

test('downloads the selected installer without credentials in its URL', async () => {
  const api = createClientInstallApi(async (input, init) => {
    assert.equal(input, '/v1/platform/installers/standard?platform=windows&frameworks=opencode%2Ccodex');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.redirect, 'error');
    return new Response('script', { headers: { 'content-type': 'application/octet-stream' } });
  });
  assert.equal(await (await api.download('windows', ['opencode', 'codex'])).text(), 'script');
});

test('refuses an unexpected successful HTML document and keeps server errors', async () => {
  const html = createClientInstallApi(async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }));
  await assert.rejects(html.download('linux', ['opencode']), /WEB_INSTALLER_FORMAT/);
  const details = { code: 'FORBIDDEN', message: '无权限', error_id: 'err-id', request_id: 'req-id', retryable: false };
  const failure = createClientInstallApi(async () => Response.json(details, { status: 403 }));
  await assert.rejects(failure.download('linux', ['opencode']), error => {
    assert.ok(error instanceof ApiRequestError);
    assert.deepEqual(error.details, details);
    return true;
  });
});

test('downloads dedicated installers and allowlisted assets without accepting a file path', async () => {
  const calls: string[] = [];
  const api = createClientInstallApi(async input => {
    calls.push(String(input));
    return new Response('artifact', { headers: { 'content-type': 'application/zip' } });
  });
  const scripts = createClientInstallApi(async input => {
    calls.push(String(input));
    return new Response('script', { headers: { 'content-type': 'application/octet-stream' } });
  });
  await scripts.downloadVariant('ras-client', 'linux', []);
  await api.downloadAsset('codex.assets', 'codex-collector-bundle.zip');
  await scripts.downloadAsset('xiaoo-collector');
  await assert.rejects(api.downloadAsset('codex.assets', '../local.env'), /WEB_UNKNOWN_INSTALL_ASSET/);
  assert.deepEqual(calls, [
    '/v1/platform/installers/ras-client?platform=linux',
    '/v1/platform/install-assets/codex.assets?file=codex-collector-bundle.zip',
    '/v1/platform/install-assets/xiaoo-collector',
  ]);
});

test('creates a device enrollment token with the browser session and keeps it out of URLs', async () => {
  const api = createClientInstallApi(async (input, init) => {
    assert.equal(input, '/v1/platform/reliability/install-tokens');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(String(init?.body)), { platform: 'macos', installCollectors: true });
    return Response.json({ installToken: 'sample-enrollment-only', expiresAt: '2026-11-28T10:25:00Z', commands: {} }, { status: 201 });
  });
  assert.deepEqual(await api.enrollmentToken('macos'), { installToken: 'sample-enrollment-only', expiresAt: '2026-11-28T10:25:00Z' });
});

test('enrollment requests a token from the same-origin server IP over HTTP', async () => {
  const origin = 'http://192.0.2.42:4311';
  const api = createClientInstallApi(async (input, init) => {
    assert.equal(new URL(String(input), origin).href, origin + '/v1/platform/reliability/install-tokens');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.method, 'POST');
    return Response.json({ installToken: 'sample-enrollment-only', expiresAt: '2027-01-01T00:00:00Z' }, { status: 201 });
  });
  assert.equal((await api.enrollmentToken('linux')).installToken, 'sample-enrollment-only');
});

test('copied OpenTelemetry and Dify settings use the same project scoped receiver', () => {
  const setup = otlpExporterConfig('https://example.test/', 'project');
  const base = 'https://example.test/v1/projects/project/observation/otlp';
  assert.equal(setup.traceEndpoint, base + '/v1/traces');
  assert.deepEqual(setup.environment.split('\n'), [
    'OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf', 'OTEL_EXPORTER_OTLP_ENDPOINT=' + base,
    'OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20replace-with-personal-api-key',
  ]);
  assert.deepEqual(setup.difyEnvironment.split('\n'), [
    'ENABLE_OTEL=true', 'OTEL_EXPORTER_TYPE=otlp', 'OTEL_EXPORTER_OTLP_PROTOCOL=http',
    'OTLP_BASE_ENDPOINT=' + base, 'OTLP_TRACE_ENDPOINT=' + base + '/v1/traces',
    'OTLP_METRIC_ENDPOINT=' + base + '/v1/metrics', 'OTLP_API_KEY=replace-with-personal-api-key',
  ]);
  assert.deepEqual(setup.difyAgentEnvironment.split('\n'), [
    'DIFY_AGENT_TRAJECTORY_ENABLED=true',
    'DIFY_AGENT_TRAJECTORY_OTLP_TRACES_ENDPOINT=' + base + '/v1/traces',
    'DIFY_AGENT_TRAJECTORY_OTLP_HEADERS={"Authorization":"Bearer replace-with-personal-api-key"}',
  ]);
});

test('every installable framework has a project reporting target and channels are shared', () => {
  const origin = 'https://platform.example';
  const project = 'example';
  const available = Object.keys(supportedFrameworks);
  assert.equal(Object.hasOwn(installerVariants, 'goal-plus'), false);
  assert.equal(Object.hasOwn(installAssets, 'goal-plus.assets'), false);
  assert.deepEqual(collectorReportingTargets(origin, project, ['goal-plus']), []);
  for (const python of ['langchain', 'llamaindex', 'autogen']) {
    assert.deepEqual(collectorReportingTargets(origin, project, [python]), [{
      key: 'traces', label: 'platform.clientInstall.collectorTraces',
      url: origin + '/v1/projects/example/observation/otlp/v1/traces', frameworks: [python],
    }]);
  }
  for (const name of available) {
    const routes = collectorReportingTargets(origin, project, [name]);
    assert.ok(routes.length, 'missing project reporting target for ' + name);
    assert(routes.every(route => route.url.startsWith(origin + '/v1/projects/example/observation/')));
  }
  const routes = collectorReportingTargets(origin, project, ['claude', 'deepseek-harness', 'codeagent', 'trae', 'opencode', 'codex', 'pi-agent', 'dify', 'qwencode', 'mcts-xgovernor']);
  assert.deepEqual(routes.find(route => route.key === 'logs')?.frameworks, ['claude', 'deepseek-harness', 'codeagent', 'qwencode', 'mcts-xgovernor']);
  assert.deepEqual(routes.find(route => route.key === 'traces')?.frameworks, ['trae', 'opencode', 'codex', 'pi-agent', 'dify', 'qwencode', 'mcts-xgovernor']);
  assert.deepEqual(routes.map(route => route.key).sort(), ['logs', 'metrics', 'traces']);
});

test('OpenCode displays the project collector configuration', () => {
  assert.equal(otlpExporterConfig('https://platform.example/', 'example').openCodeEnvironment, [
    'AGENT_INSIGHT_PLATFORM_URL=https://platform.example',
    'PROJECT_ID=example',
    'AGENT_INSIGHT_CAPTURE_TOKEN=replace-with-personal-api-key',
  ].join('\n'));
});

test('xiaoO uses the project OTLP Trace endpoint and Bearer credential setting', () => {
  assert.deepEqual(otlpExporterConfig('https://platform.example/', 'example').xiaooEnvironment.split('\n'), [
    'AGENT_INSIGHT_OTLP_TRACES_URL=https://platform.example/v1/projects/example/observation/otlp/v1/traces',
    'AGENT_INSIGHT_CAPTURE_TOKEN=replace-with-personal-api-key',
  ]);
});

test('default OpenCode setup works without entering or exporting a project ID', () => {
  const platform = 'https://platform.example';
  const token = 'local-collector-test-token';
  const settings = openCodeExportSettings({ AGENT_INSIGHT_PLATFORM_URL: platform, AGENT_INSIGHT_CAPTURE_TOKEN: token }, '/test');
  assert.equal(settings?.endpoint.href, platform + '/v1/projects/default/observation/otlp/v1/traces');
  assert.doesNotMatch(otlpExporterConfig(platform, 'default').openCodeEnvironment, /^PROJECT_ID=/m);
  assert.match(otlpExporterConfig(platform, 'deployed-scope').openCodeEnvironment, /^PROJECT_ID=deployed-scope$/m);
});

test('the default OpenCode command downloads the short launcher and supplies the credential to Bash', () => {
  assert.equal(integrationInstallCommands('https://platform.example', ['opencode'], 'sample-personal-key').linux,
    "curl -fsS 'https://platform.example/install' | bash -s -- --key 'sample-personal-key'");
  for (const sdk of ['langchain', 'autogen']) {
    const codeOnly = integrationInstallCommands('https://platform.example', [sdk], 'sample-personal-key');
    assert.equal(codeOnly.linux, undefined);
    assert.equal(codeOnly.windows, undefined);
    assert.equal(codeOnly.showWindows, false);
  }
});

test('ordinary agents can be combined and Python setups replace or clear the current selection', () => {
  assert.deepEqual(toggleInstallFramework(['opencode'], 'claude'), ['opencode', 'claude']);
  assert.deepEqual(toggleInstallFramework(['opencode', 'claude'], 'claude'), ['opencode']);
  const pythonSetups = ['langchain', 'llamaindex', 'autogen'];
  for (const python of pythonSetups) {
    assert.deepEqual(toggleInstallFramework(['opencode', 'claude'], python), [python]);
    for (const other of pythonSetups.filter(value => value !== python)) {
      assert.deepEqual(toggleInstallFramework([other], python), [python]);
    }
    assert.deepEqual(toggleInstallFramework([python], python), []);
    assert.deepEqual(toggleInstallFramework([python], 'opencode'), ['opencode']);
  }
  const llamaIndex = integrationInstallCommands('https://platform.example', ['llamaindex'], 'sample-personal-key');
  assert.match(llamaIndex.linux!, /--agents 'llamaindex'$/);
  assert.match(llamaIndex.windows!, /frameworks=llamaindex/);
});

test('resident installation produces a reusable command independently of enrollment time', () => {
  const origin = 'http://192.0.2.42:4311';
  const selected = ['opencode', 'claude'];
  const sessionKey = 'sample-personal-key';
  const installKey = 'sample-device-install-key';
  const options = { deviceInstallKey: installKey };
  const first = integrationInstallCommands(origin, selected, sessionKey, options);
  const again = integrationInstallCommands(origin, selected, sessionKey, options);
  assert.equal(first.linux, "curl -fsS 'http://192.0.2.42:4311/install' | bash -s -- --install-key 'sample-device-install-key' --agents 'opencode,claude'");
  assert.equal(again.linux, first.linux);
  assert.doesNotMatch(first.linux!, /sample-personal-key|--token/);
  assert.match(first.windows!, /Authorization = 'Bearer sample-personal-key'/);
  assert.doesNotMatch(first.windows!, /sample-device-install-key/);
});

test('downloads the same personal installer from advanced options while keeping device enrollment session based', async () => {
  const requests: { url: string; authorization: string | null }[] = [];
  const api = createClientInstallApi(async (input, init) => {
    requests.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') });
    return new Response('script', { headers: { 'content-type': 'application/octet-stream' } });
  });
  await api.downloadVariant('standard', 'linux', ['opencode', 'claude'], undefined, 'personal-fixture');
  await api.downloadVariant('ras-client', 'linux', [], undefined, 'personal-fixture');
  const previousOptions = { opencodeMajor: '2', modelProxy: true } as const;
  await api.downloadVariant('standard', 'windows', ['opencode'], undefined, 'personal-fixture', previousOptions);
  await api.downloadVariant('standard', 'linux', ['claude'], undefined, 'personal-fixture', previousOptions);
  await api.downloadVariant('auto', 'linux', [], undefined, 'personal-fixture', openCodeInstallOptions(['claude'], previousOptions));
  await api.downloadVariant('auto', 'linux', [], undefined, 'personal-fixture', openCodeInstallOptions([], previousOptions));
  assert.deepEqual(requests.map(request => request.authorization),
    ['Bearer personal-fixture', null, 'Bearer personal-fixture', 'Bearer personal-fixture', 'Bearer personal-fixture', 'Bearer personal-fixture']);
  assert.deepEqual(requests.map(request => request.url), [
    '/v1/platform/installers/standard?platform=linux&frameworks=opencode%2Cclaude',
    '/v1/platform/installers/ras-client?platform=linux',
    '/v1/platform/installers/standard?platform=windows&frameworks=opencode&opencode-major=2&model-proxy=enable',
    '/v1/platform/installers/standard?platform=linux&frameworks=claude',
    '/v1/platform/installers/auto?platform=linux',
    '/v1/platform/installers/auto?platform=linux&opencode-major=2&model-proxy=enable',
  ]);
});

test('loads account installation access independently of installer selections', async () => {
  const apiKey = 'aic1_sample.' + 'a'.repeat(43);
  const frameworks = { linux: ['opencode', 'dify'], windows: ['opencode'] };
  const autoGen = { filename: 'agent_insight_autogen-0.1.0-py3-none-any.whl' };
  const api = createClientInstallApi(async (input, init) => {
    assert.equal(input, '/v1/platform/installers/auto?platform=linux');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ apiKey, frameworks, autoGen });
  });
  assert.deepEqual(await api.installationAccess(), { apiKey, frameworks, autoGen });
  const invalidMetadata = createClientInstallApi(async () => Response.json({ apiKey, autoGen: { filename: '../secret' } }));
  assert.deepEqual(await invalidMetadata.installationAccess(), { apiKey });
});

test('supports both installers, terminal selection, quoted overrides and platform capability checks', () => {
  const origin = 'https://platform.example';
  const key = 'sample-key';
  const initial = integrationInstallCommands(origin, ['opencode'], key);
  assert.match(initial.linux!, /\/install' \| bash -s -- --key 'sample-key'/);
  assert.match(initial.windows!, /\/standard\?platform=windows&frameworks=opencode/);
  assert.match(initial.windows!, /Authorization = 'Bearer sample-key'/);
  const auto = integrationInstallCommands(origin, [], key);
  assert.match(auto.linux!, /\/install' \| bash -s -- --key 'sample-key' --select$/);
  assert.match(auto.windows!, /\/auto\?platform=windows'/);
  const dify = integrationInstallCommands(origin, ['dify'], key, { difyEndpoint: "https://dify.example/a'b/v1/traces" });
  assert.equal(dify.showWindows, false);
  assert.deepEqual(dify.windowsSetupNoticeKeys, ['platform.clientInstall.difyWindowsSetup']);
  assert.ok(dify.linux?.endsWith("--agents 'dify' --dify-endpoint 'https://dify.example/a'\\''b/v1/traces'"));
  const mcts = integrationInstallCommands(origin, ['mcts-xgovernor'], key, { mctsRepository: "/opt/team's MCTS" });
  assert.deepEqual(mcts.windowsSetupNoticeKeys, ['platform.clientInstall.mctsWindowsSetup']);
  assert.ok(mcts.linux?.endsWith("--agents 'mcts-xgovernor' --mcts-repo '/opt/team'\\''s MCTS'"));
  assert.equal(integrationInstallCommands(origin, ['mcts-xgovernor'], key).invalid, 'mcts');
  assert.equal(integrationInstallCommands(origin, ['dify'], key, { difyEndpoint: 'https://name:password@example.test/run' }).invalid, 'dify');
  const unsupported = integrationInstallCommands(origin, ['llamaindex'], key, { frameworks: { linux: ['llamaindex'], windows: [] } });
  assert.ok(unsupported.linux);
  assert.equal(unsupported.showWindows, true);
  assert.equal(unsupported.windows, undefined);

  const frameworks = { linux: ['opencode', 'xiaoo', 'actrail'], macos: ['opencode', 'xiaoo'], windows: ['opencode'] };
  const xiaoo = integrationInstallCommands(origin, ['xiaoo'], key, { frameworks });
  assert.ok(xiaoo.macosAvailable && xiaoo.linuxAvailable);
  const partial = integrationInstallCommands(origin, ['actrail', 'xiaoo'], key, { frameworks });
  assert.ok(partial.macosAvailable && partial.linuxAvailable);
  assert.match(partial.linux!, /--agents 'actrail,xiaoo'/);
  const portable = integrationInstallCommands(origin, ['opencode'], key, { frameworks });
  assert.equal(portable.macosAvailable, true);
  assert.equal(portable.linux, initial.linux);
  const linuxOnly = integrationInstallCommands(origin, ['actrail'], key, { frameworks });
  assert.equal(linuxOnly.macosAvailable, false);
  assert.match(linuxOnly.linux!, /\/install' \| bash -s -- --key 'sample-key' --agents 'actrail'/);
  const mixed = integrationInstallCommands(origin, ['opencode', 'qwencode', 'qwenpaw'], key, { frameworks });
  assert.match(mixed.windows!, /frameworks=opencode%2Cqwencode%2Cqwenpaw/);
  assert.deepEqual(mixed.windowsMissingFrameworks, ['Qwen Code', 'QwenPaw']);
  assert.deepEqual(mixed.windowsSetupNoticeKeys, []);
  assert.deepEqual(integrationInstallCommands(origin, ['qwencode'], key).windowsMissingFrameworks, []);
  const macOnly = integrationInstallCommands(origin, ['opencode'], key, { frameworks: { ...frameworks, linux: [] } });
  assert.equal(macOnly.linuxAvailable, false);
  assert.equal(macOnly.macosAvailable, true);
  assert.equal(macOnly.linux, initial.linux);
});

test('the OpenCode major version selection reaches both installation commands', () => {
  const origin = 'https://platform.example';
  const key = 'sample-key';
  const windows = integrationInstallCommands(origin, ['opencode'], key, { opencodeMajor: '1' }).windows!;
  assert.match(windows, /opencode-major=1/);
  assert.match(integrationInstallCommands(origin, ['opencode'], key, { opencodeMajor: '1' }).linux!, /--opencode-major '1'$/);
  assert.match(integrationInstallCommands(origin, [], key, { opencodeMajor: '2' }).windows!, /opencode-major=2/);
  const withoutOpenCode = integrationInstallCommands(origin, ['claude'], key, { opencodeMajor: '1' });
  assert.doesNotMatch(withoutOpenCode.windows!, /opencode-major/);
  assert.doesNotMatch(withoutOpenCode.linux!, /opencode-major/);
  assert.doesNotMatch(integrationInstallCommands(origin, ['opencode'], key).windows!, /opencode-major/);
});

test('the model gateway switch reaches both installation commands', () => {
  const origin = 'https://platform.example';
  const key = 'sample-key';
  const enabled = integrationInstallCommands(origin, ['opencode'], key, { modelProxy: true });
  assert.match(enabled.windows!, /model-proxy=enable/);
  assert.match(enabled.linux!, /--model-proxy 'enable'$/);
  assert.match(integrationInstallCommands(origin, [], key, { modelProxy: true }).windows!, /model-proxy=enable/);
  const withoutOpenCode = integrationInstallCommands(origin, ['claude'], key, { modelProxy: true });
  assert.doesNotMatch(withoutOpenCode.windows!, /model-proxy/);
  assert.doesNotMatch(withoutOpenCode.linux!, /model-proxy/);
  assert.doesNotMatch(integrationInstallCommands(origin, ['opencode'], key).windows!, /model-proxy/);
});

test('the short command passes Dify and MCTS values as literal shell arguments', { skip: process.platform === 'win32' }, () => {
  const difyEndpoint = "https://dify.example/a'$(printf injected)/v1/traces";
  const mctsRepository = "/opt/team's MCTS; $(printf injected)";
  const command = integrationInstallCommands('https://platform.example', ['dify', 'mcts-xgovernor'], 'key-with-\'quote',
    { difyEndpoint, mctsRepository }).linux;
  assert(command);
  const stdout = execFileSync('bash', ['-c', 'curl() { printf "%s\u005cn" \'printf "%s\\n" "$@"\'; }\n' + command], { encoding: 'utf8' });
  assert.deepEqual(stdout.trimEnd().split('\n'), [
    '--key', "key-with-'quote", '--agents', 'dify,mcts-xgovernor', '--dify-endpoint', difyEndpoint, '--mcts-repo', mctsRepository,
  ]);
});

test('LangChain and LangGraph configure a direct OTLP exporter with a scoped Bearer key', () => {
  const setup = langChainTraceConfig('https://platform.example', 'project', 'sample-key');
  assert.equal(setup.traceEndpoint, 'https://platform.example/v1/projects/project/observation/otlp/v1/traces');
  assert.match(setup.environment, /AGENT_INSIGHT_CAPTURE_TOKEN=sample-key/);
  assert.doesNotMatch(setup.environment, /LANGFUSE_SECRET_KEY|observation\/langfuse/);
  assert.match(setup.code, /span_exporter=exporter/);
  assert.match(setup.code, /headers=\{"Authorization": "Bearer " \+ os\.environ\["AGENT_INSIGHT_CAPTURE_TOKEN"\]\}/);
  assert.match(setup.code, /CallbackHandler\(public_key=/);
  assert.doesNotMatch(setup.code, /sample-key/);
});

test('protects the AutoGen asset download', () => {
  const origin = 'https://platform.example';
  const key = 'sample-key';
  const filename = 'agent_insight_autogen-0.1.0-py3-none-any.whl';
  const commands = autoGenPackageCommands(origin, filename, key)!;
  assert.match(commands.install, /Authorization: Bearer sample-key/);
  assert.match(commands.install, /\/v1\/platform\/install-assets\/autogen-package\?file=agent_insight_autogen-0\.1\.0-py3-none-any\.whl/);
  assert.match(commands.install, /python -m pip install/);
  assert.match(commands.refresh, /--force-reinstall --no-deps --no-cache-dir/);
  assert.match(commands.refresh, /python -m pip check/);
  assert.equal(autoGenPackageCommands(origin, '../secret', key), undefined);
});

test('Claude native sender uses the project logs receiver and explicit exporter config', () => {
  const config = otlpExporterConfig('https://platform.example', 'example').claudeEnvironment;
  assert(config.includes('CLAUDE_CODE_ENABLE_TELEMETRY=1'));
  assert(config.includes('OTEL_LOGS_EXPORTER=otlp'));
  assert(config.includes('OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=https://platform.example/v1/projects/example/observation/otlp/v1/logs'));
  assert(config.includes('OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer replace-with-personal-api-key"'));
});

test('an enrollment token expires at the server deadline and rejects an invalid timestamp', () => {
  const deadline = '2026-11-28T10:25:00Z';
  const time = Date.parse(deadline);
  assert.equal(enrollmentTokenExpired(deadline, time - 1), false);
  assert.equal(enrollmentTokenExpired(deadline, time), true);
  assert.equal(enrollmentTokenExpired(deadline, time + 1), true);
  assert.equal(enrollmentTokenExpired('invalid', time), true);
});
