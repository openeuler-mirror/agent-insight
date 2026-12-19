import { dirname, isAbsolute, join } from 'node:path';
import { isInstalledIdentity, isInstalledService, readPrivateJson } from '../src/install/device-client-files';

async function run() {
  const [configuration, ...extra] = process.argv.slice(2);
  if (!configuration || !isAbsolute(configuration) || extra.length) throw new Error('DEVICE_CLIENT_CONFIGURATION_MISSING_SERVICE_FILE');
  const settings = await readPrivateJson(configuration);
  const identity = await readPrivateJson(join(dirname(configuration), 'identity.json'));
  if (!isInstalledService(settings) || !isInstalledIdentity(identity)) throw new Error('DEVICE_CLIENT_CONFIGURATION_INVALID');
  process.chdir(settings.workingDirectory);
  const optional = {
    DEVICE_OPENCODE_BINARY: settings.opencodeBinary,
    DEVICE_OPENCODE_CONFIG: settings.opencodeConfig,
    DEVICE_OPENCODE_MODEL: settings.opencodeModel,
    DEVICE_HARBOR_CAPTURE_KEY: process.env.DEVICE_HARBOR_CAPTURE_KEY || identity.captureKey,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value) process.env[key] = value;
    else delete process.env[key];
  }
  for (const [key, value] of Object.entries({
    AGENT_INSIGHT_HOME: settings.insightHome,
    AGENT_INSIGHT_BENCHMARK_RUNTIME: settings.benchmarkRuntime,
    XDG_CONFIG_HOME: settings.xdgConfigHome,
    XIAOO_CONFIG: settings.xiaooConfig,
    AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG: settings.jiuwenEnterpriseConfig,
    AGENT_INSIGHT_JIUWEN_WS_URL: settings.jiuwenWsUrl,
  })) {
    if (value) process.env[key] = value;
  }
  Object.assign(process.env, {
    PATH: settings.path,
    AGENT_INSIGHT_JIUWEN_TRACE_ROUTING: settings.jiuwenTraceRouting ? '1' : '0',
    DEVICE_CLIENT_URL: identity.origin,
    DEVICE_CLIENT_PROJECT_ID: 'default',
    DEVICE_CLIENT_ID: identity.clientId,
    DEVICE_CLIENT_TOKEN: identity.deviceCredential,
    DEVICE_CLIENT_AGENT_VERSION: settings.agentVersion,
    DEVICE_CLIENT_STATE_DIRECTORY: settings.stateDirectory,
    DEVICE_CLIENT_READY_FILE: settings.readyFile,
    DEVICE_CLIENT_START_ID: settings.startId,
    DEVICE_RAS_CONFIG_DIRECTORY: join(settings.stateDirectory, 'ras-config'),
    DEVICE_OPENCODE_WORKING_DIRECTORY: settings.workingDirectory,
  });
  process.argv.splice(2);
  await import('./execute-evaluations');
}

void run().catch(error => {
  const code = error instanceof Error && /^DEVICE_CLIENT_[A-Z_]+$/.test(error.message)
    ? error.message : 'DEVICE_CLIENT_CONFIGURATION_INVALID';
  process.stderr.write(code + '\n');
  process.exitCode = 1;
});
