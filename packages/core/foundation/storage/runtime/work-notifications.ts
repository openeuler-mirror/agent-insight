import { defineStatement } from './statements';
import type { WriteSession } from '../interfaces/transactional/session';

const channel = 'agent_insight_work';
const queues = [
  'trace-index', 'trace-deletion', 'trace-visibility', 'ordinary-experiment', 'device-execution', 'skill-optimization',
  'evaluation-task', 'experiment-retry', 'dataset-generation', 'configuration-parse', 'recorded-batch',
  'benchmark', 'trajectory', 'workbench', 'workbench-repair', 'diagnosis', 'trace-diagnosis', 'case-diagnosis', 'debug-workbench',
] as const;
export type WorkQueue = typeof queues[number];
export const workChannel = channel;
export const workNotification = defineStatement<'write', WorkQueue, never>(
  'write', 'storage.notify-work', 'SELECT pg_notify($1, $2)', queue => [channel, queue],
);

export async function notifyWork(session: WriteSession, queue: WorkQueue) {
  await session.execute(workNotification, queue);
}

export interface WorkListener {
  wake(queue: WorkQueue): void;
  subscribed(): void;
  onError(error: unknown): void;
}

export function isWorkQueue(value: string | undefined): value is WorkQueue {
  return queues.some(queue => queue === value);
}

export function createLocalWorkNotifications() {
  const listeners = new Set<WorkListener>();
  return {
    publish(queue: WorkQueue) {
      for (const listener of listeners) {
        queueMicrotask(() => {
          if (!listeners.has(listener)) return;
          try {
            listener.wake(queue);
          } catch (error) {
            listener.onError(error);
          }
        });
      }
    },
    listen(listener: WorkListener) {
      listeners.add(listener);
      listener.subscribed();
      return { async close() { listeners.delete(listener); } };
    },
  };
}
