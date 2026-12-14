import type { SettingDocument } from '../../settings/setting-service';
import type { AgentBackgroundTask, AgentBackgroundTaskReader } from '../interfaces/background-task-service';

interface TaskJournal {
  jobs: { task: AgentBackgroundTask; expiresAt: number }[];
}

export const emptyAgentTaskJournal = (): TaskJournal => ({ jobs: [] });

export function createAgentBackgroundTaskReader(journal: Pick<SettingDocument<TaskJournal>, 'read'>, now = Date.now): AgentBackgroundTaskReader {
  return async (context, query) => {
    const { jobs } = await journal.read(context);
    const readAt = now();
    const visible = jobs.map(({ task, expiresAt }) => task.status === 'running' && expiresAt <= readAt
      ? { ...task, status: 'failed' as const, endedAt: readAt } : task);
    const tasks = visible.filter(task => (!query.skill || task.skill === query.skill) &&
      (query.version === undefined || task.skillVersion === query.version) && (!query.taskType || task.taskType === query.taskType));
    const counts = { queued: 0, running: 0, done: 0, failed: 0 };
    for (const task of tasks) counts[task.status]++;
    const active = visible.filter(task => task.status === 'running').length;
    return { tasks, counts, snapshot: { max: 1, permitsLeft: 1 - active, active, waiting: 0 } };
  };
}
