import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import {
  installAssetFile, installerIdentifier, parseInstallerSelection,
} from '../../../../../../packages/core/foundation/device-management/client-install-input';
import type {
  ClientInstallDownloadService, InstallDownload, PersonalInstallService,
} from '../../../../../../packages/core/foundation/device-management/client-install-download-service';
import { deviceManagementError } from '../../../../../../packages/core/foundation/device-management/device-management-input';
import type { AccountCaptureKeys, AccountScopedKeys } from '../../../../../../packages/core/project-auth/interfaces/account-session-service';
import type { InstallationAccountService } from '../../../../../../packages/core/project-auth/interfaces/installation-account-service';
import { bearerOf, directPlatformOrigin, json, type ProjectRequest } from '../../../http/shared/project-request';

function singleDownloadParameter(params: URLSearchParams, key: string) {
  const values = params.getAll(key);
  if (values.length > 1) throw deviceManagementError('INSTALL_DOWNLOAD_INVALID_QUERY', 'invalid-input', 'Each download parameter may be provided once.');
  return values[0] as string | undefined;
}

function download(res: ServerResponse, artifact: InstallDownload) {
  res.writeHead(200, {
    'Content-Type': artifact.mediaType,
    'Content-Length': artifact.bytes.length,
    'Content-Disposition': 'attachment; filename="' + artifact.filename + '"',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }).end(artifact.bytes);
}

const bootstrapOriginMarker = '"__AGENT_INSIGHT_INSTALL_ORIGIN__"';
function bindBootstrapOrigin(artifact: InstallDownload, origin: string, required: boolean) {
  const script = artifact.bytes.toString('utf8');
  const marker = script.indexOf(bootstrapOriginMarker);
  if (marker < 0 && !required) return artifact;
  if (marker < 0 || marker !== script.lastIndexOf(bootstrapOriginMarker)) {
    throw deviceManagementError('INSTALL_BOOTSTRAP_UNAVAILABLE', 'unavailable', 'A current client installation package is required.');
  }
  return { ...artifact, bytes: Buffer.from(script.replace(bootstrapOriginMarker, () => JSON.stringify(origin))) };
}

export function createClientInstallDownloadController(
  service: ClientInstallDownloadService, authorize: ProjectRequest, projectId: string,
  personal?: {
    keys: AccountCaptureKeys;
    installKeys: AccountScopedKeys;
    installers: (origin: string) => PersonalInstallService;
    installation?: InstallationAccountService;
  }, configuredOrigin?: string,
) {
  const pattern = /^\/v1\/platform\/(installers|install-assets)\/([^/]+)$/;
  async function integrationInstaller(origin: string | undefined, username: string, variant: string, parameters: URLSearchParams, requestId: string) {
    if (!personal?.installation || !origin) {
      throw deviceManagementError('INSTALL_ACCOUNT_UNAVAILABLE', 'unavailable', 'Username installation is disabled or standalone account mode is unavailable.');
    }
    const selection = parseInstallerSelection(
      variant, singleDownloadParameter(parameters, 'platform'), singleDownloadParameter(parameters, 'frameworks'),
      singleDownloadParameter(parameters, 'opencode-major'), singleDownloadParameter(parameters, 'model-proxy'),
    );
    const account = await personal.installation.authorize(username);
    return personal.installers(origin).installer(
      { projectId, principalId: account.principalId, requestId }, selection, account.captureKey,
    );
  }
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const bootstrap = req.method === 'GET' && url.pathname === '/install';
    const match = pattern.exec(url.pathname);
    if (!bootstrap && !match) return false;
    const origin = configuredOrigin ?? (personal ? directPlatformOrigin(req) : undefined);
    if (bootstrap) {
      if (url.search) throw deviceManagementError('INSTALL_DOWNLOAD_INVALID_QUERY', 'invalid-input', 'The installation entry point does not accept query parameters.');
      if (!origin) {
        throw deviceManagementError('INSTALL_BOOTSTRAP_UNAVAILABLE', 'unavailable', 'Configure the public platform origin before publishing client installers.');
      }
      const artifact = await service.getInstaller({ projectId, principalId: 'client-install', requestId }, {
        variant: 'ras-client', platform: 'linux', frameworks: [],
      });
      download(res, bindBootstrapOrigin(artifact, origin, true));
      return true;
    }
    if (!match || (req.method !== 'GET' && !(req.method === 'POST' && match[1] === 'installers'))) return false;
    const key = installerIdentifier(match[2]);
    const credential = bearerOf(req);
    const username = match[1] === 'installers' ? singleDownloadParameter(url.searchParams, 'username') : undefined;
    if (req.method === 'GET' && !credential && username !== undefined) {
      if (key !== 'standard' && key !== 'auto') {
        throw deviceManagementError('INSTALL_ACCOUNT_VARIANT_UNSUPPORTED', 'invalid-input', 'Username installation supports the standard and auto installers.');
      }
      download(res, await integrationInstaller(origin, username, key, url.searchParams, requestId));
      return true;
    }
    const capture = req.method === 'GET' && personal ? await personal.keys.verify(credential) : undefined;
    const deviceInstall = req.method === 'GET' && match[1] === 'installers' && (key === 'standard' || key === 'auto')
      ? await personal?.installKeys.verify(credential) : undefined;
    const identity = capture ?? deviceInstall;
    const context = identity ? { ...identity, requestId } : await authorize(req, projectId, requestId);
    if (match[1] === 'install-assets' && key === 'goal-plus.assets') {
      throw deviceManagementError('INSTALL_ARTIFACT_NOT_AVAILABLE', 'not-found', 'The requested distribution file is unavailable.');
    }
    const get = (param: string) => singleDownloadParameter(url.searchParams, param);
    if (match[1] === 'install-assets') {
      const file = installAssetFile(get('file'));
      if (key === 'harbor-runtime' && service.openHarborRuntime) {
        const asset = await service.openHarborRuntime(context, file);
        res.writeHead(200, {
          'Content-Type': 'application/gzip', 'Content-Length': asset.size, 'Cache-Control': 'no-store',
          'Content-Disposition': 'attachment; filename="' + asset.filename + '"',
          'X-Checksum-Sha256': asset.sha256, 'X-Content-Type-Options': 'nosniff',
        });
        await pipeline(asset.stream, res);
        return true;
      }
      download(res, await service.getAsset(context, { key, file }));
      return true;
    }
    const selection = parseInstallerSelection(key, get('platform'), get('frameworks'), get('opencode-major'), get('model-proxy'));
    if (req.method === 'POST') {
      if (personal && (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site')) {
        throw deviceManagementError('INSTALL_REQUEST_ORIGIN_FORBIDDEN', 'forbidden', 'Use the client installation page to prepare the command.');
      }
      const apiKey = selection.variant !== 'ras-client' ? await personal?.keys.issue(context.principalId) : undefined;
      if (!personal || !apiKey || !origin) throw deviceManagementError('INSTALL_ACCOUNT_REQUIRED', 'forbidden', 'Sign in with an account that supports personal collection.');
      const [account, availability, deviceInstallKey] = await Promise.all([
        personal.keys.verify(apiKey), personal.installers(origin).available(context), personal.installKeys.issue(context.principalId),
      ]);
      json(res, 200, { apiKey, deviceInstallKey, username: account?.username, ...availability });
      return true;
    }
    if (identity && personal && origin) {
      const captureKey = capture ? credential : await personal.keys.issue(context.principalId);
      if (!captureKey) throw deviceManagementError('INSTALL_ACCOUNT_REQUIRED', 'forbidden', 'Sign in with an account that supports personal collection.');
      download(res, await personal.installers(origin).installer(context, selection, captureKey));
      return true;
    }
    const artifact = await service.getInstaller(context, selection);
    download(res, selection.variant === 'ras-client' && origin ? bindBootstrapOrigin(artifact, origin, false) : artifact);
    return true;
  };
}
