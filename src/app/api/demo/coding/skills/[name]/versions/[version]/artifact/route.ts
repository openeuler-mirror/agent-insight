import { demoResponse } from '@/lib/demo/coding/http';
import { loadDemoSkillArtifact } from '@/lib/demo/coding/skill-asset';
import { authenticateDevice } from '@/lib/reliability/client-registry';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ name: string; version: string }> },
) {
  return demoResponse(req, 'demo-coding-skill-artifact', async () => {
    const { name, version } = await params;
    const identity = await authenticateDevice(req);
    return loadDemoSkillArtifact(identity.user, decodeURIComponent(name), Number(version));
  });
}
