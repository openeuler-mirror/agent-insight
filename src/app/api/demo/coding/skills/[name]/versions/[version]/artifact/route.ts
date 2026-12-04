import { demoResponse, withDemoDeviceOwner } from '@/lib/demo/coding/http';
import { loadDemoSkillArtifact } from '@/lib/demo/coding/skill-asset';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ name: string; version: string }> },
) {
  return demoResponse(req, 'demo-coding-skill-artifact', async () => {
    const { name, version } = await params;
    return withDemoDeviceOwner(req, user => loadDemoSkillArtifact(user, name, Number(version)));
  }, true);
}
