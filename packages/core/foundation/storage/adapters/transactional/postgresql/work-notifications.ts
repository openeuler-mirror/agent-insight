import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { isWorkQueue, workChannel as channel, type WorkListener } from '../../../runtime/work-notifications';

export function listenForPostgresWork(connectionString: string, listener: WorkListener) {
  const shutdown = new AbortController();
  async function listen() {
    while (!shutdown.signal.aborted) {
      const client = new Client({ connectionString, application_name: 'agent-insight-work-listener',
        connectionTimeoutMillis: 2500, keepAlive: true });
      const disconnected = new AbortController();
      client.on('error', error => disconnected.abort(error));
      client.once('end', () => disconnected.abort(new Error('Work notification connection closed')));
      client.on('notification', ({ channel: received, payload }) => {
        if (received === channel && isWorkQueue(payload)) listener.wake(payload);
      });
      const signal = AbortSignal.any([disconnected.signal, shutdown.signal]);
      try {
        await client.connect();
        signal.throwIfAborted();
        await client.query('LISTEN ' + channel);
        signal.throwIfAborted();
        listener.subscribed();
        if (!signal.aborted) await once(signal, 'abort');
        signal.throwIfAborted();
      } catch (error) {
        if (!shutdown.signal.aborted) listener.onError(error);
      } finally {
        await client.end().catch(() => {});
      }
      if (!shutdown.signal.aborted) await delay(1000, undefined, { signal: shutdown.signal }).catch(() => {});
    }
  }

  const finished = listen();
  return {
    async close() {
      shutdown.abort();
      await finished;
    },
  };
}
