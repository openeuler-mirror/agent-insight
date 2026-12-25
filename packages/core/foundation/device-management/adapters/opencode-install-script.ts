import { createHash } from 'node:crypto';
import type { InstallDownload } from '../client-install-download-service';

export function opencodeInstallScript(
  platform: 'linux' | 'macos' | 'windows', origin: string, apiKey: string, collector: Buffer, uploader: Buffer, upgrade: Buffer, v1?: Buffer,
  opencodeMajor?: '1' | '2',
): InstallDownload {
  const asset = (bytes: Buffer) => ({ digest: createHash('sha256').update(bytes).digest('hex'), data: bytes.toString('base64') });
  const release = { origin, key: apiKey, opencodeMajor, 1: v1 && asset(v1), 2: asset(collector), uploader: asset(uploader) };
  const installer = upgrade.toString('utf8') + '\nmodule.exports(' + JSON.stringify(release) + ');\n';
  const windows = platform === 'windows';
  const script = windows
    ? `$ErrorActionPreference = 'Stop'\n@'\n${installer}'@ | node -\nexit $LASTEXITCODE\n`
    : `#!/usr/bin/env bash\nset -e\nnode - <<'AGENT_INSIGHT_INSTALL'\n${installer}AGENT_INSIGHT_INSTALL\n`;
  return { filename: 'agent-insight-standard-setup.' + (windows ? 'ps1' : 'sh'), mediaType: 'application/octet-stream', bytes: Buffer.from(script) };
}
