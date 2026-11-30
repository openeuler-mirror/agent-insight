import type { ServerResponse } from 'node:http';
import type { ModelProxyReply } from '../../../../packages/core/foundation/task-model/task-model-service';
import { json } from './project-request';

export async function sendOfflineModelReply(res: ServerResponse, output: ModelProxyReply) {
  if (output.kind === 'json') {
    json(res, 200, output.body);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  if (output.kind === 'sse') {
    res.end(output.events.map(item => (item.event ? 'event: ' + item.event + '\n' : '') + 'data: ' + item.data + '\n\n').join(''));
    return;
  }
  for await (const chunk of output.chunks) {
    if (res.destroyed) return;
    if (res.write(chunk)) continue;
    await new Promise<void>(resolve => {
      const resume = () => {
        res.off('drain', resume);
        res.off('close', resume);
        resolve();
      };
      res.once('drain', resume);
      res.once('close', resume);
      if (res.destroyed) resume();
    });
  }
  if (!res.destroyed) res.end();
}
