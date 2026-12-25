import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { archiveZip } from '../../common/archives/zip';
import { deviceEvaluationKind, harborDeviceEvaluationVersion, type DeviceEvaluationInput } from '../../device-protocol/evaluation-execution';
import type { Ack, Envelope, HandlerResult } from '../../device-protocol';
import { deviceManagementError } from '../device-management-input';
import type { ClientInstallDownloadService, InstallDownload } from '../client-install-download-service';

const fixtureNotice = 'Agent Insight Mock download fixture. No device or network operations.';
const text = (filename: string, mediaType: string, contents: string): InstallDownload => ({
  filename, mediaType, bytes: Buffer.from(contents),
});

function gzipTarReadme(kind: 'ras' | 'client') {
  const body = Buffer.from('Agent Insight Mock ' + kind + ' bundle\n' + fixtureNotice + '\n');
  const header = Buffer.alloc(512);
  header.write('README.txt', 0, 'ascii');
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(body.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 'ascii');
  header.write('ustar\0' + '00', 257, 'ascii');
  const checksum = header.reduce((sum, value) => sum + value, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return gzipSync(Buffer.concat([header, body, Buffer.alloc(512 - body.length), Buffer.alloc(1024)]));
}

function exampleMessages(): InstallDownload {
  const examplePayload: DeviceEvaluationInput = {
    executionMode: 'harbor', runId: 'mock-run', caseId: 'mock-case', prompt: 'Describe the offline fixture.', timeoutMs: 30_000,
    traceId: '11111111111111111111111111111111', spanId: '2222222222222222',
  };
  const bytes = Buffer.from(JSON.stringify(examplePayload));
  const message: Envelope = {
    messageId: 'mock-message', type: deviceEvaluationKind, version: harborDeviceEvaluationVersion,
    correlationId: examplePayload.runId, sequence: 1,
    payload: {
      projectId: 'mock-project', id: 'mock-artifact', revision: '1', sizeBytes: bytes.length,
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    },
  };
  const ack: Ack = { messageId: message.messageId, receivedDigest: message.payload.digest };
  const result: HandlerResult = { messageId: message.messageId, outcome: 'processed' };
  return text('example-messages.json', 'application/json',
    JSON.stringify({ mock: true, message, examplePayload, ack, result }, null, 2) + '\n');
}

const assetNames = {
  claude: 'claude-collector.js',
  'claude-context-uploader': 'claude-context-uploader.js',
  'codex.assets': [
    'codex-collector-bundle.zip', 'install-modules.cjs', 'trace-transport.cjs', 'codex-trace-core.cjs', 'config-core.cjs',
    'hook-handler.cjs', 'relay.cjs', 'install.cjs', 'uninstall.cjs', 'self-check.cjs', 'build-vsix.cjs',
    'extension-package.json', 'extension.cjs', 'ide-trace-core.cjs', 'extension.vsixmanifest', 'Content_Types.xml',
  ],
  'deepseek-harness.assets': [
    'package.json', 'index.js', 'cordis.patch.yml', 'process-lock.mjs', 'dsh-context-source.mjs', 'dsh-context-details.mjs', 'replay-compat.mjs',
  ],
  'example-messages': 'example-messages.json',
  'hermes-plugin': 'hermes-plugin.py',
  'jiuwen-extension': 'extension.py',
  'llamaindex-collector': 'agent-insight-llamaindex.zip',
  'mcts-xgovernor.assets': ['mcts-xgovernor-collector.zip'],
  'openclaw-watcher': 'openclaw-watcher.js',
  opencode: 'opencode-collector.js',
  'opencode-commands.si-optimizer': 'si-optimizer.md',
  'opencode-offline-fix': 'opencode-offline-fix.sh',
  'opencode-tui': 'opencode-tui.ts',
  'opencode-upgrade': 'opencode-upgrade.cjs',
  'opencode-v1': 'opencode-v1-collector.js',
  'opencode-uploader': 'opencode-uploader.cjs',
  'pi-agent.assets': [
    'pi-agent-bundle.zip', 'package.json', 'pi-agent-insight.ts', 'pi-trace-core.cjs', 'self-check.cjs', 'uninstall.cjs',
    'install.cjs', 'trace-transport.cjs', 'install-modules.cjs', 'pi-trace-helpers.cjs',
  ],
  'qoder-desktop-vsix': 'agent-insight-qoder.vsix',
  'qoder-jetbrains-plugin': 'agent-insight-qoder-jetbrains.zip',
  'qwencode-collector': ['configure.mjs', 'install.mjs'],
  'qwenpaw-collector': 'agent-insight-qwenpaw.zip',
  'xiaoo-collector': 'xiaoo-collector.py',
  trae: 'agent-insight-trae-collector.vsix',
  'workbuddy-collector': [
    'workbuddy_setup.mjs', 'collector.mjs', 'session-registry.mjs', 'mapper.cjs', 'sdk-log.cjs', 'trace-transport.cjs',
  ],
} satisfies Record<string, string | readonly string[]>;

const unavailable = () =>
  deviceManagementError('INSTALL_ASSET_MOCK_UNAVAILABLE', 'not-found', 'This file is unavailable in the download Mock.');

function assetFixture(filename: string): InstallDownload {
  if (filename === 'opencode-collector.js' || filename === 'opencode-v1-collector.js') {
    const entry = filename === 'opencode-collector.js'
      ? 'export default { id: "agent-insight.trace", setup() {}, insightCheck() {} };'
      : 'export default Object.assign(function WittySkillInsightOtelPlugin() { return {}; }, { insightCheck() {} });';
    return text(filename, 'application/javascript', '/* ' + fixtureNotice + ' */\n' + entry + '\n');
  }
  if (filename === 'opencode-upgrade.cjs') return text(filename, 'application/javascript',
    'module.exports = () => console.log(' + JSON.stringify(fixtureNotice) + ');\n');
  if (filename === 'example-messages.json') return exampleMessages();
  const suffix = filename.slice(filename.lastIndexOf('.') + 1);
  switch (suffix) {
    case 'zip':
      return { filename, mediaType: 'application/zip', bytes: archiveZip({ 'README.txt': fixtureNotice + '\n' }) };
    case 'json':
      return text(filename, 'application/json', JSON.stringify({
        name: 'agent-insight-download-mock', version: '0.0.0', private: true, description: fixtureNotice,
      }, null, 2) + '\n');
    case 'js':
    case 'cjs':
    case 'mjs':
    case 'ts':
      return text(filename, 'application/javascript', '/* ' + fixtureNotice + ' */\n');
    case 'py':
      return text(filename, 'text/x-python', '# ' + fixtureNotice + '\n');
    case 'sh':
      return text(filename, 'text/x-shellscript', '#!/usr/bin/env bash\n# ' + fixtureNotice + '\nexit 1\n');
    case 'md':
      return text(filename, 'text/markdown', '# Offline asset download fixture\n\n' + fixtureNotice + '\n');
    case 'yml':
      return text(filename, 'application/yaml', '# ' + fixtureNotice + '\n{}\n');
    default:
      throw unavailable();
  }
}

export function createClientInstallDownloadMock(): ClientInstallDownloadService {
  return {
    async getInstaller(_context, { variant, platform }) {
      const name = 'agent-insight-' + variant + '-setup.';
      const notice = platform === 'windows'
        ? 'Write-Output "' + fixtureNotice + '"\r\nexit 1\r\n'
        : '#!/usr/bin/env bash\nprintf \'%s\\n\' \'' + fixtureNotice + '\'\nexit 1\n';
      return text(name + (platform === 'windows' ? 'ps1' : 'sh'), 'application/octet-stream', notice);
    },
    async getAsset(_context, { key, file }) {
      if (key === 'bundle') {
        if (file !== 'ras' && file !== 'client') {
          throw deviceManagementError('INSTALL_ASSET_INVALID_FILE', 'invalid-input', 'Select a registered bundle file.');
        }
        return { filename: 'agent-insight-' + file + '.tar.gz', mediaType: 'application/gzip', bytes: gzipTarReadme(file) };
      }
      const selection = Object.hasOwn(assetNames, key) ? assetNames[key as keyof typeof assetNames] : undefined;
      if (!selection) throw unavailable();
      if (typeof selection === 'string') {
        if (file !== undefined) {
          throw deviceManagementError('INSTALL_ASSET_INVALID_FILE', 'invalid-input', 'This asset has no file selector.');
        }
        return assetFixture(selection);
      }
      if (!file || !selection.includes(file)) {
        throw deviceManagementError('INSTALL_ASSET_INVALID_FILE', 'invalid-input', 'Select a file registered for this asset.');
      }
      return assetFixture(file);
    },
  };
}
