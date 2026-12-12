import { randomUUID } from 'node:crypto';
import type { InteractionReply } from '../../foundation/agent-runtime/interfaces/interactive-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import { filePath, filesDigest, invalid, missing, skillFiles, skillWorkspaceError } from '../validation/skill-workspace-input';
import type { GeneratorAttachment, GeneratorChat, GeneratorInteraction, GeneratorPublication, GeneratorSession, GeneratorSettings, SkillGeneratorService } from '../interfaces/skill-generator-service';
import type { SkillCatalogService } from '../interfaces/skill-optimization-service';
import { archiveSkill } from './skill-archive';

type File = { content: string; created: string; modified: string };
interface ActiveChat extends Extract<GeneratorChat, { done: Promise<unknown> }> {
  id: string;
  fingerprint: string;
  answer?(reply: InteractionReply['reply'] | undefined): void;
}
interface State {
  session: GeneratorSession;
  files: Map<string, File>;
  attachments: Map<string, { meta: GeneratorAttachment; bytes: Uint8Array }>;
  chats: Map<string, ActiveChat>;
  replyKeys: Map<string, string>;
  allowMockWorkspace?: boolean;
  active?: ActiveChat;
  publication?: { digest: string; result: Promise<GeneratorPublication> };
}
interface Scope {
  sessions: Map<string, State>;
  openKeys: Map<string, { title: string; id: string }>;
}

const prefix = 'mock-optimization-generator-';
const defaultSettings: GeneratorSettings = { modelConfigId: null, scenario: 'general', webSearchEnabled: false };
const conflict = (message: string) => skillWorkspaceError('STATE_CONFLICT', 'conflict', message);

function relativePath(path: string): string {
  if (path === '/workspace') return '';
  if (!path.startsWith('/workspace/')) throw invalid('path');
  return filePath(path.slice('/workspace/'.length));
}

function generatorSkillName(state: State) {
  const title = state.session.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'generated-skill';
  return title + '-' + state.session.id.slice(-8);
}

function contents(state: State) {
  return Object.fromEntries([...state.files].map(([path, file]) => [path, file.content]));
}

function snapshot(state: State) {
  return { ...state.session, files: [...state.files].map(([path, file]) => ({ path: '/workspace/' + path, content: file.content })) };
}

export function createSkillGeneratorMock(catalog: SkillCatalogService, { delayMs = 180, now = Date.now, readSettings, interactionFixtures = false }: {
  delayMs?: number;
  interactionFixtures?: boolean;
  now?: () => number;
  readSettings?: (context: CallContext) => Promise<{ configs: readonly { id: string }[]; webSearchAvailable: boolean }>;
} = {}): SkillGeneratorService {
  const owners = new Map<string, Scope>();
  function scope(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let value = owners.get(key);
    if (!value) {
      if (owners.size >= 64) throw conflict('The generation workspace has reached its owner capacity.');
      value = { sessions: new Map(), openKeys: new Map() };
      owners.set(key, value);
    }
    return value;
  }

  function owned(context: CallContext, id: string) {
    const state = scope(context).sessions.get(id);
    if (!state) throw missing();
    return state;
  }

  function put(state: State, path: string, content: string) {
    if (Buffer.byteLength(content) > 256 * 1024 || content.includes('\0')) throw invalid('file content');
    const previous = state.files.get(path);
    const time = new Date(Math.max(now(), previous ? Date.parse(previous.modified) + 1 : 0)).toISOString();
    const file = { content, created: previous?.created ?? time, modified: time };
    state.files.set(path, file);
    state.session.updatedAt = time;
    return file;
  }

  function info(state: State, path: string) {
    const relative = relativePath(path);
    const name = relative.split('/').at(-1) || 'workspace';
    const file = state.files.get(relative);
    if (file) return { path, name, isDirectory: false, size: Buffer.byteLength(file.content), mimeType: 'text/plain',
      modified_at: file.modified, created_at: file.created };
    if (!relative || [...state.files.keys()].some(key => key.startsWith(relative + '/'))) {
      return { path, name, isDirectory: true, size: 0, mimeType: 'inode/directory',
        modified_at: state.session.updatedAt, created_at: state.session.updatedAt };
    }
    throw missing();
  }

  function readFile(state: State, path: string) {
    const file = state.files.get(relativePath(path));
    if (!file) throw missing();
    return file;
  }

  function attachmentList(state: State) {
    return [...state.attachments.values()].map(value => ({ ...value.meta }));
  }

  return {
    async list(context) {
      return [...scope(context).sessions.values()].map(({ session }) => ({
        id: session.id, title: session.title, updatedAt: session.updatedAt,
      })).reverse();
    },
    async open(context, title, key) {
      const owner = scope(context);
      const prior = key ? owner.openKeys.get(key) : undefined;
      if (prior) {
        if (prior.title !== title) throw conflict('This request key was already used for another title.');
        return structuredClone(snapshot(owned(context, prior.id)));
      }
      if (owner.sessions.size >= 64 || owner.openKeys.size >= 512) throw conflict('The generation workspace has reached its session capacity.');
      const session: GeneratorSession = {
        id: prefix + randomUUID(), title, updatedAt: new Date(now()).toISOString(), files: [], messages: [], settings: { ...defaultSettings },
      };
      const state: State = { session, files: new Map(), attachments: new Map(), chats: new Map(), replyKeys: new Map() };
      owner.sessions.set(session.id, state);
      if (key) owner.openKeys.set(key, { title, id: session.id });
      return structuredClone(snapshot(state));
    },
    async read(context, id) {
      return structuredClone(snapshot(owned(context, id)));
    },
    async rename(context, id, title) {
      const state = owned(context, id);
      state.session.title = title;
      state.session.updatedAt = new Date(now()).toISOString();
      return structuredClone(snapshot(state));
    },
    async remove(context, id) {
      const state = owned(context, id);
      state.active?.cancel();
      scope(context).sessions.delete(id);
    },
    async start(context, id, message, key, settings = defaultSettings) {
      const fingerprint = JSON.stringify([message, settings.modelConfigId, settings.scenario, settings.webSearchEnabled]);
      if (settings.modelConfigId !== null || settings.webSearchEnabled) {
        const state = owned(context, id);
        const replay = key ? state.chats.get(key) : undefined;
        if (!replay) {
          const configured = await readSettings?.(context);
          if (settings.modelConfigId !== null && !configured?.configs.some(config => config.id === settings.modelConfigId)) {
            throw invalid('modelConfigId');
          }
          if (settings.webSearchEnabled && !configured?.webSearchAvailable) throw conflict('Web search is not configured for this project.');
        }
      }
      const state = owned(context, id);
      const prior = key ? state.chats.get(key) : undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw conflict('This request key was already used for another generation request.');
        return prior;
      }
      if (state.active) throw conflict('A generation run is already active.');
      if (state.session.messages.length >= 128) throw conflict('The generation session has reached its message capacity.');
      const runId = 'mock-skill-generation-' + randomUUID();
      const text = 'Mock Skill generator saved instructions in the workspace.';
      const skillName = generatorSkillName(state);
      const previous = state.files.get('SKILL.md')?.content;
      const markdown = (previous ?? '---\nname: ' + skillName + '\ndescription: Generated workspace sample\n---\n\n# ' + state.session.title + '\n') +
        '\n## Instructions\n\n' + message + '\n';
      skillFiles({ ...contents(state), 'SKILL.md': markdown });
      let finish!: (terminal: 'done' | 'cancelled') => void;
      const done = new Promise<'done' | 'cancelled'>(resolve => { finish = resolve; });
      let timer: ReturnType<typeof setTimeout>;
      const generate = (reply?: InteractionReply['reply']) => {
        timer = setTimeout(() => {
          put(state, 'SKILL.md', markdown);
          const detail = Array.isArray(reply) ? reply.flat().join(', ') : reply;
          const outcome = detail === null ? 'Question skipped.' : detail === 'reject' ? 'Continued without simulated workspace access.' :
            detail === undefined ? '' : 'Mock reply: ' + detail;
          state.session.messages.push({ id: randomUUID(), role: 'agent', content: outcome ? text + ' ' + outcome : text });
          state.active = undefined;
          finish('done');
        }, delayMs);
      };
      state.session.settings = { ...settings };
      state.session.messages.push({ id: randomUUID(), role: 'user', content: message });
      const run: ActiveChat = { id: runId, fingerprint, text, done, cancel() {
        if (state.active !== run) return;
        if (run.answer) run.answer(undefined);
        clearTimeout(timer);
        state.active = undefined;
        finish('cancelled');
      } };
      state.active = run;
      const fixture = interactionFixtures ? /^\[mock:(question|permission)\](?:\s|$)/.exec(message)?.[1] : undefined;
      if (fixture && !(fixture === 'permission' && state.allowMockWorkspace)) {
        const requestId = 'mock-generator-interaction-' + randomUUID();
        const event: GeneratorInteraction['event'] = fixture === 'question'
          ? { event: 'question', data: { requestId, questions: [{ question: 'How detailed should the guide be?',
            options: [{ label: 'Concise' }, { label: 'Detailed' }], custom: true }] } }
          : { event: 'permission', data: { requestId, title: 'Allow the simulated workspace read?', pattern: ['mock://workspace'] } };
        run.interaction = {
          event,
          answered: new Promise(resolve => {
            run.answer = reply => {
              clearTimeout(timer);
              run.answer = undefined;
              resolve(reply !== undefined);
              if (reply !== undefined) generate(reply);
            };
          }),
        };
        timer = setTimeout(() => run.cancel(), 30_000);
        timer.unref();
      } else generate();
      if (key) state.chats.set(key, run);
      return run;
    },
    async reply(context, input, key) {
      if (input.scope.kind !== 'generator') throw missing();
      const state = owned(context, input.scope.sessionId);
      const fingerprint = JSON.stringify(input);
      const prior = state.replyKeys.get(key);
      if (prior) {
        if (prior !== fingerprint) throw conflict('This request key was already used for another interaction reply.');
        return { success: true };
      }
      const run = state.active;
      if (!run?.answer || run.interaction?.event.event !== input.kind ||
          run.interaction.event.data.requestId !== input.requestId) throw missing();
      if (input.kind === 'permission' && input.reply === 'always') state.allowMockWorkspace = true;
      run.answer(input.reply);
      state.replyKeys.set(key, fingerprint);
      return { success: true };
    },
    async stop(context, id) {
      const active = owned(context, id).active;
      active?.cancel();
      return { success: true, cancelled: Boolean(active), runId: active?.id };
    },
    async listAttachments(context, id) {
      return attachmentList(owned(context, id));
    },
    async uploadAttachments(context, id, requests) {
      const state = owned(context, id);
      if (state.attachments.size + requests.length > 32) throw conflict('The generation session has reached its attachment capacity.');
      const names = new Set<string>();
      for (const input of requests) {
        if (names.has(input.name) || state.attachments.has(input.name)) throw conflict('An attachment with this name already exists.');
        if (input.bytes.byteLength > 256 * 1024 || filePath(input.name).includes('/')) throw invalid('attachment');
        names.add(input.name);
      }
      const stored = requests.map(input => {
        const meta = { name: input.name, size: input.bytes.byteLength, relPath: 'attachments/' + input.name, mime: input.mime, mtimeMs: now() };
        state.attachments.set(input.name, { meta, bytes: input.bytes.slice() });
        return { ...meta };
      });
      return stored;
    },
    async removeAttachment(context, id, name) {
      const state = owned(context, id);
      if (!state.attachments.delete(name)) throw missing();
      return attachmentList(state);
    },
    async listFiles(context, id, path) {
      const state = owned(context, id);
      if (!info(state, path).isDirectory) throw invalid('directory');
      const relative = relativePath(path);
      const prefix = relative ? relative + '/' : '';
      const names = new Set([...state.files.keys()].filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length).split('/')[0]));
      return [...names].sort().map(name => {
        const entry = info(state, path + '/' + name);
        return { name: entry.name, path: entry.path, type: entry.isDirectory ? 'dir' : 'file', size: entry.size, modified_at: entry.modified_at };
      });
    },
    async fileInfo(context, id, path) {
      return info(owned(context, id), path);
    },
    async readFile(context, id, path) {
      const state = owned(context, id);
      return { ...info(state, path), isText: true, encoding: 'utf8', content: readFile(state, path).content };
    },
    async saveFile(context, id, path, content, previousModifiedAt) {
      const state = owned(context, id);
      if (state.active) throw conflict('Wait until the generation run finishes before editing.');
      const file = readFile(state, path);
      if (file.modified !== previousModifiedAt) throw conflict('The workspace file changed. Reload before saving.');
      const saved = put(state, relativePath(path), content);
      return { path, saved: true, size: Buffer.byteLength(saved.content), modified_at: saved.modified };
    },
    async downloadFile(context, id, path) {
      return Buffer.from(readFile(owned(context, id), path).content);
    },
    async downloadSession(context, id) {
      return archiveSkill(skillFiles(contents(owned(context, id))));
    },
    async snapshot(context, id) {
      const state = owned(context, id);
      return { name: generatorSkillName(state), files: skillFiles(contents(state)) };
    },
    async publish(context, id) {
      const state = owned(context, id);
      if (state.active) throw conflict('Wait until the generation run finishes before publishing.');
      const files = skillFiles(contents(state));
      const name = generatorSkillName(state);
      const digest = filesDigest(files) + name;
      if (state.publication?.digest === digest) return state.publication.result;
      const work = catalog.storeSkill(context, name, files, true, 'generated').then(receipt => ({
        skill: { name: receipt.name }, version: { version: receipt.version }, isNewSkill: receipt.version === 1,
      }));
      state.publication = { digest, result: work };
      try {
        return await work;
      } catch (error) {
        if (state.publication?.result === work) state.publication = undefined;
        throw error;
      }
    },
  };
}
