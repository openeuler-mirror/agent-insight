import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  installAssetFile, installerIdentifier, parseInstallerSelection,
} from '../../../../packages/core/foundation/device-management/client-install-input';
import type {
  ClientInstallDownloadService, InstallDownload,
} from '../../../../packages/core/foundation/device-management/client-install-download-service';
import { deviceManagementError } from '../../../../packages/core/foundation/device-management/device-management-input';
import type { ProjectRequest } from '../http/project-request';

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
) {
  const pattern = /^\/v1\/platform\/(installers|install-assets)\/([^/]+)$/;
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = pattern.exec(url.pathname);
    if (!match || req.method !== 'GET') return false;
    const context = await authorize(req, projectId, requestId);
    const key = installerIdentifier(match[2]);
    const get = (param: string) => singleDownloadParameter(url.searchParams, param);
    const artifact = match[1] === 'installers'
      ? await service.getInstaller(context, parseInstallerSelection(key, get('platform'), get('frameworks')))
      : await service.getAsset(context, { key, file: installAssetFile(get('file')) });
    download(res, artifact);
    return true;
  };
}
