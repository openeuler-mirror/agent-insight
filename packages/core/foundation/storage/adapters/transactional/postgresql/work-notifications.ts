import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { defineStatement } from '../../../runtime/statements';
import type { WriteSession } from '../../../interfaces/transactional/session';

const channel = 'agent_insight_work';
const queues = ['trace-index', 'ordinary-experiment', 'device-execution', 'skill-optimization'] as const;
type WorkQueue = typeof queues[number];

const notify = defineStatement<'write', WorkQueue, never>(
  'write', 'storage.notify-work', 'SELECT pg_notify($1, $2)', queue => [channel, queue],
);

export async function notifyWork(session: WriteSession, queue: WorkQueue) {
  await session.execute(notify, queue);
}

interface WorkListener {
  wake(queue: WorkQueue): void;
  subscribed(): void;
  onError(error: unknown): void;
}

function isWorkQueue(value: string | undefined): value is WorkQueue {
  return queues.some(queue => queue === value);
}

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
