import type { FrameworkContextItem, FrameworkInteraction, FrameworkUpload } from './observation-framework-service';
import type { ObservationValue } from './trace-service';
import { observationError } from './observation-errors';

const invalid = () => observationError('OBSERVATION_FRAMEWORK_INVALID', 'invalid-input', 'Provide valid framework IDs, interactions and timestamps.');
type RecordValue = Record<string, ObservationValue>;

function object(input: unknown): RecordValue {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  return input as RecordValue;
}

function text(input: unknown, required = false): string | undefined {
  if (input === undefined && !required) return undefined;
  if (typeof input !== 'string' || (required && !input.trim())) throw invalid();
  return input;
}

function timestamp(input: unknown) {
  if (input === undefined) return undefined;
  const ms = typeof input === 'number' ? input : typeof input === 'string' ? Date.parse(input) : NaN;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 18_446_744_073_709) throw invalid();
  return ms;
}

function interaction(raw: unknown): FrameworkInteraction {
  const input = object(raw);
  const data = input.data === undefined ? {} : object(input.data);
  const recorded = Object.fromEntries(['id', 'message_id', 'tool_calls', 'tool_call_id', 'parts', 'reasoning', 'reasoning_content',
    'model', 'name', 'input', 'output', 'subagent_session_id'].flatMap(key => input[key] === undefined ? [] : [[key,input[key]]]));
  return {
    type: text(input.type), role: text(input.role), timestamp: timestamp(input.timestamp),
    content: input.content, data: Object.keys({ ...data, ...recorded }).length ? { ...data, ...recorded } : undefined,
  };
}

export function parseFrameworkUpload(input: unknown): FrameworkUpload {
  const raw = object(input);
  if (!Array.isArray(raw.interactions) || raw.opencode_cli_completed !== undefined && typeof raw.opencode_cli_completed !== 'boolean') throw invalid();
  const taskId = text(raw.task_id, true);
  const framework = text(raw.framework, true);
  if (!taskId || !framework) throw invalid();
  return {
    taskId, framework, interactions: raw.interactions.map(interaction), query: text(raw.query), result: text(raw.final_result),
    agentName: text(raw.agentName), skill: text(raw.skill), skillVersion: text(raw.skill_version), timestamp: timestamp(raw.timestamp),
    completed: raw.opencode_cli_completed === true,
  };
}

export function parseFrameworkCompletion(input: unknown) {
  const raw = object(input);
  const taskId = text(raw.task_id, true);
  const time = timestamp(raw.completed_at);
  if (!taskId || raw.completed_at !== undefined && typeof raw.completed_at !== 'string') throw invalid();
  return { taskId, completedAt: time === undefined ? undefined : new Date(time).toISOString() };
}

export function parseFrameworkSupplement(input: unknown) {
  const raw = object(input);
  const sessionId = text(raw.sessionId, true);
  if (!sessionId || !Array.isArray(raw.items)) throw invalid();
  const kinds = ['system_prompt', 'hook_context', 'tool_output', 'subagent_map', 'turn_end'] as const;
  const items = raw.items.map(value => {
    const data = object(value);
    const kind = kinds.find(kind => kind === data.kind);
    if (!kind) throw invalid();
    return { kind, value: data } satisfies FrameworkContextItem;
  });
  return { sessionId, items };
}
