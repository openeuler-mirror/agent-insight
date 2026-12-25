import { createClientErrorIngest } from '@/lib/shared/server/client-errors';
import { webLogger } from '@/lib/shared/server/platform-logger';

let report: ReturnType<typeof createClientErrorIngest> | undefined;

export function POST(request: Request) {
  return (report ??= createClientErrorIngest(webLogger()))(request);
}
