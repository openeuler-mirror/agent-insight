import type { CallContext } from '../../common/context/call-context';
import { buildOfflineModelReply } from '../application/offline-model';
import { taskModelError } from '../task-model-input';
import type { DocumentParser, TaskModelCompleted, TaskModelProxyService, TaskModelStart, TaskModelStarted } from '../task-model-service';

interface TaskSession {
  readonly owner: string;
  readonly input: TaskModelStart;
  readonly response: TaskModelStarted;
  readonly startedAt: number;
  tokens: number;
  modelCalls: number;
  lastActiveAt: number;
  complete?: TaskModelCompleted;
}

const maxIdleMs = 60 * 60 * 1000;
const maxSessions = 1000;

export function createTaskModelProxyMock({ now = Date.now }: { now?: () => number } = {}): TaskModelProxyService {
  const sessions = new Map<string, TaskSession>();
  const scope = (context: CallContext, taskId: string) => JSON.stringify([context.projectId, taskId]);
  const owner = (context: CallContext) => context.principalId;
  const missing = () => taskModelError('TASK_MODEL_NOT_FOUND', 'not-found', 'Task model session not found.');

  function ownedTask(context: CallContext, taskId: string) {
    const record = sessions.get(scope(context, taskId));
    if (!record || record.owner !== owner(context) || now() - record.lastActiveAt >= maxIdleMs) throw missing();
    return record;
  }

  return {
    async start(context, taskId, input) {
      const current = now();
      for (const [key, record] of sessions) {
        if (current - record.lastActiveAt >= maxIdleMs) sessions.delete(key);
      }
      const key = scope(context, taskId);
      const previous = sessions.get(key);
      if (previous) {
        if (previous.owner !== owner(context)) throw missing();
        if (previous.input.query !== input.query || previous.input.label !== input.label || previous.input.model !== input.model) {
          throw taskModelError('TASK_MODEL_START_CONFLICT', 'conflict', 'Retry with the same task model settings.');
        }
        previous.lastActiveAt = current;
        return { ...previous.response };
      }
      if (sessions.size >= maxSessions) {
        throw taskModelError('TASK_MODEL_CAPACITY', 'capacity', 'The offline task model session limit was reached.');
      }
      const response: TaskModelStarted = {
        status: 'ok', task_id: taskId, label: input.label, query: input.query, message: 'Offline task model capture started.',
      };
      sessions.set(key, {
        owner: owner(context), input: { ...input }, response, startedAt: current, lastActiveAt: current,
        tokens: 0, modelCalls: 0,
      });
      return { ...response };
    },
    async forward(context, taskId, path, input) {
      const record = ownedTask(context, taskId);
      if (record.complete) throw taskModelError('TASK_MODEL_SESSION_CLOSED', 'conflict', 'The task model session is closed.');
      const current = now();
      const reply = buildOfflineModelReply(path, input, { now: current, defaultModel: record.input.model });
      record.tokens += reply.totalTokens;
      record.modelCalls++;
      record.lastActiveAt = current;
      return reply;
    },
    async complete(context, taskId) {
      const record = ownedTask(context, taskId);
      const current = now();
      record.lastActiveAt = current;
      record.complete ??= {
        status: 'ok',
        summary: {
          task_id: taskId, framework: 'task-model-mock',
          duration: Math.max(0, (current - record.startedAt) / 1000),
          tokens: record.tokens, skills: [], query_preview: record.input.query?.slice(0, 50),
        },
        upload_result: { mode: 'mock', archived: false, modelCalls: record.modelCalls },
      };
      return structuredClone(record.complete);
    },
  };
}

export function createDocumentParserMock(): DocumentParser {
  return {
    async parse(_context, document) {
      const { filename, mediaType, bytes } = document;
      const header = Buffer.from(bytes.subarray(0, 5)).toString('ascii');
      if (filename.toLowerCase().endsWith('.pdf') || mediaType === 'application/pdf' || header === '%PDF-') {
        throw taskModelError('DOCUMENT_MOCK_PDF_UNSUPPORTED', 'unsupported-media', 'The offline parser accepts UTF-8 text uploads.');
      }
      const invalid = () => taskModelError('DOCUMENT_TEXT_INVALID', 'invalid-content', 'The upload is not valid UTF-8 text.');
      if (bytes.includes(0)) throw invalid();
      try { return { content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
      catch { throw invalid(); }
    },
  };
}
