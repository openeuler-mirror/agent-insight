import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  installAssetFile, installerIdentifier, parseInstallerSelection,
} from '../../../../packages/core/foundation/device-management/client-install-input';
import type {
  ClientInstallDownloadService, InstallDownload, PersonalInstallService,
} from '../../../../packages/core/foundation/device-management/client-install-download-service';
import { deviceManagementError } from '../../../../packages/core/foundation/device-management/device-management-input';
import type { AccountCaptureKeys } from '../../../../packages/core/project-auth/interfaces/account-session-service';
import { bearerOf, json, type ProjectRequest } from '../http/project-request';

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

export function createClientInstallDownloadController(
  service: ClientInstallDownloadService, authorize: ProjectRequest, projectId: string,
  personal?: {
    keys: AccountCaptureKeys;
    origin: string;
    installers: PersonalInstallService;
  },
) {
  const pattern = /^\/v1\/platform\/(installers|install-assets)\/([^/]+)$/;
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = pattern.exec(url.pathname);
    if (!match || (req.method !== 'GET' && !(req.method === 'POST' && match[1] === 'installers'))) return false;
    const credential = bearerOf(req);
    const capture = req.method === 'GET' && personal ? await personal.keys.verify(credential) : undefined;
    const context = capture ? { ...capture, requestId } : await authorize(req, projectId, requestId);
    const key = installerIdentifier(match[2]);
    if (match[1] === 'install-assets' && key === 'goal-plus.assets') {
      throw deviceManagementError('INSTALL_ARTIFACT_NOT_AVAILABLE', 'not-found', 'The requested distribution file is unavailable.');
    }
    const get = (param: string) => singleDownloadParameter(url.searchParams, param);
    if (match[1] === 'install-assets') {
      download(res, await service.getAsset(context, { key, file: installAssetFile(get('file')) }));
      return true;
    }
    const selection = parseInstallerSelection(key, get('platform'), get('frameworks'));
    if (req.method === 'POST') {
      if (personal && req.headers.origin !== personal.origin) {
        throw deviceManagementError('INSTALL_REQUEST_ORIGIN_FORBIDDEN', 'forbidden', 'Use the client installation page to prepare the command.');
      }
      const apiKey = selection.variant !== 'ras-client' ? await personal?.keys.issue(context.principalId) : undefined;
      if (!personal || !apiKey) throw deviceManagementError('INSTALL_ACCOUNT_REQUIRED', 'forbidden', 'Sign in with an account that supports personal collection.');
      const [account, availability] = await Promise.all([personal.keys.verify(apiKey), personal.installers.available(context)]);
      json(res, 200, { apiKey, username: account?.username, ...availability });
      return true;
    }
    if (capture && personal && credential) {
      download(res, await personal.installers.installer(context, selection, credential));
      return true;
    }
    const artifact = await service.getInstaller(context, selection);
    download(res, artifact);
    return true;
  };
}
