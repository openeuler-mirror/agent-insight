import { webLogger } from '@/lib/server/platform-logger';
import { exchangeSession } from '@/lib/api/session';

export async function POST(request: Request) {
  return exchangeSession(request, {
    logger: webLogger(),
    apiUrl: process.env.AGENT_INSIGHT_API_URL ?? 'http://127.0.0.1:4310',
    projectId: process.env.OBS_PROJECT_ID ?? 'acceptance',
  });
}
