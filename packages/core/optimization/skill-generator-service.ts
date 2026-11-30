import type { ConsoleEvent, InteractionReply } from '../foundation/agent-runtime/console-service';
import type { RuntimeDialogEvent } from '../foundation/agent-runtime/interactive-service';
import type { CallContext } from '../foundation/common/context/call-context';
import type { SkillFiles } from './skill-optimization-service';

export interface GeneratorSettings {
  modelConfigId: string | null;
  scenario: 'general' | 'ops';
  webSearchEnabled: boolean;
}

export const initialGeneratorSettings = (): GeneratorSettings => ({ modelConfigId: null, scenario: 'general', webSearchEnabled: false });

export interface GeneratorSummary { id: string; title: string; updatedAt: string }
export interface GeneratorSession extends GeneratorSummary {
  settings: GeneratorSettings;
  messages: { id: string; role: 'user' | 'agent'; content: string }[];
  files: { path: string; content: string }[];
}
export interface GeneratorAttachment { name: string; size: number; relPath: string; mime: string; mtimeMs: number }
export interface GeneratorAttachmentInput { name: string; mime: string; bytes: Uint8Array }
export interface GeneratorFileInfo {
  path: string; name: string; isDirectory: boolean; size: number; mimeType: string; modified_at: string; created_at: string;
}
export interface GeneratorFileEntry {
  name: string; path: string; type: 'file' | 'dir'; size: number; modified_at: string;
}
export interface GeneratorInteraction {
  event: Extract<ConsoleEvent, { event: 'question' | 'permission' }>;
  answered: Promise<boolean>;
}

export type GeneratorCompletion = { mode: 'done' | 'cancelled'; text?: string };

export type GeneratorChat =
  | { interaction?: GeneratorInteraction; cancel(): void; text: string; done: Promise<'done' | 'cancelled'> }
  | { cancel(): void; completion: Promise<GeneratorCompletion>; events?: AsyncIterable<RuntimeDialogEvent> };
export interface GeneratorPublication { skill: { name: string }; version: { version: number }; isNewSkill: boolean }

export interface SkillGeneratorService {
  list(context: CallContext): Promise<GeneratorSummary[]>;
  open(context: CallContext, title: string, key?: string): Promise<GeneratorSession>;
  read(context: CallContext, id: string): Promise<GeneratorSession>;
  rename(context: CallContext, id: string, title: string): Promise<GeneratorSession>;
  remove(context: CallContext, id: string): Promise<void>;
  start(context: CallContext, id: string, message: string, key?: string, settings?: GeneratorSettings): Promise<GeneratorChat>;
  reply(context: CallContext, input: InteractionReply, key: string): Promise<{ success: true }>;
  stop(context: CallContext, id: string): Promise<{ success: true; cancelled: boolean; runId?: string }>;
  listAttachments(context: CallContext, id: string): Promise<GeneratorAttachment[]>;
  uploadAttachments(context: CallContext, id: string, input: readonly GeneratorAttachmentInput[]): Promise<GeneratorAttachment[]>;
  removeAttachment(context: CallContext, id: string, name: string): Promise<GeneratorAttachment[]>;
  listFiles(context: CallContext, id: string, path: string): Promise<GeneratorFileEntry[]>;
  fileInfo(context: CallContext, id: string, path: string): Promise<GeneratorFileInfo>;
  readFile(context: CallContext, id: string, path: string): Promise<GeneratorFileInfo & { isText: true; encoding: 'utf8'; content: string }>;
  saveFile(context: CallContext, id: string, path: string, content: string, previousModifiedAt: string):
    Promise<{ path: string; saved: true; size: number; modified_at: string }>;
  downloadFile(context: CallContext, id: string, path: string): Promise<Uint8Array>;
  downloadSession(context: CallContext, id: string): Promise<Uint8Array>;
  snapshot(context: CallContext, id: string): Promise<{ name: string; files: SkillFiles }>;
  publish(context: CallContext, id: string): Promise<GeneratorPublication>;
}
