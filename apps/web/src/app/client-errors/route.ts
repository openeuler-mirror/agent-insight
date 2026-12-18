import { createClientErrorIngest } from '@/lib/server/client-errors';
import { webLogger } from '@/lib/server/platform-logger';

let report: ReturnType<typeof createClientErrorIngest> | undefined;

export function POST(request: Request) {
  return (report ??= createClientErrorIngest(webLogger()))(request);
}
