import { demoFileResponse, demoUser } from '@/lib/demo/coding/http';
import { parseDemoExampleDownloadKind, readDemoExampleDownload } from '@/lib/demo/coding/downloads';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return demoFileResponse(req, 'demo-coding-example-download', async () => {
    const url = new URL(req.url);
    await demoUser(req, url.searchParams.get('user'));
    const kind = parseDemoExampleDownloadKind(url.searchParams.get('kind'));
    return { ...readDemoExampleDownload(kind), contentType: 'application/zip' };
  });
}
