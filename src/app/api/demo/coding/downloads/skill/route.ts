import { demoFileResponse, demoUser } from '@/lib/demo/coding/http';
import { parseDemoSkillDownloadKind, readDemoSkillDownload } from '@/lib/demo/coding/downloads';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return demoFileResponse(req, 'demo-coding-skill-download', async () => {
    const url = new URL(req.url);
    const user = await demoUser(req, url.searchParams.get('user'));
    const kind = parseDemoSkillDownloadKind(url.searchParams.get('kind'));
    const sessionId = url.searchParams.get('sessionId');
    const file = await readDemoSkillDownload(user, sessionId, kind);
    return { ...file, contentType: 'text/markdown; charset=utf-8' };
  });
}
