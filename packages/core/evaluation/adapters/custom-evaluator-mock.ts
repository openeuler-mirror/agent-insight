import { createHash, randomUUID } from 'node:crypto';
import type { CallContext } from '../../foundation/common/context/call-context';
import { customEvaluatorError, parseCustomEvaluatorCollection, parseCustomEvaluatorPublication } from '../validation/custom-evaluator-input';
import type { CustomEvaluator, CustomEvaluatorService, CustomEvaluatorVersion, EvaluatorSkillFile, EvaluatorSkillFiles, EvaluatorSkillUpload } from '../interfaces/custom-evaluator-service';

interface EvaluatorRecord {
  versions: CustomEvaluatorVersion[];
  publishedVersion?: number;
}

interface StoredSkill {
  readonly name: string;
  readonly digest: string;
  readonly files: ReadonlyMap<string, { readonly size: number; readonly content?: string }>;
}

interface Scope {
  revision: number;
  members: Map<string, EvaluatorRecord>;
  stagedSkills: Map<string, StoredSkill>;
  savedSkills: Map<string, StoredSkill>;
}

const notFound = () => customEvaluatorError('CUSTOM_EVALUATOR_NOT_FOUND', 'not-found', 'Custom evaluator or version not found.');
const latest = (record: EvaluatorRecord) => record.versions[record.versions.length - 1];

function versionOf(evaluator: CustomEvaluator, version: number, note?: string) {
  return { id: 'v' + version, version, evaluator, note };
}

function checkRevision(actual: number, expected: string) {
  if (String(actual) !== expected) throw customEvaluatorError('CUSTOM_EVALUATOR_REVISION_CONFLICT', 'conflict',
    'The custom evaluator catalog changed. Read the current revision before retrying.');
}

function collection(state: Scope) {
  return structuredClone({ revision: String(state.revision), evaluators: [...state.members.values()].map(row => latest(row).evaluator) });
}

function view(state: Scope, id: string, version?: string) {
  const row = state.members.get(id);
  if (!row) throw notFound();
  const current = latest(row);
  const selected = version === undefined ? current : row.versions.find(item => item.id === version || String(item.version) === version);
  if (!selected) throw notFound();
  return structuredClone({
    revision: String(state.revision), readOnly: selected !== current,
    versions: [...row.versions].reverse().map(({ id, version, note }) => ({ id, version, note })),
    selected, publishedVersion: row.publishedVersion,
  });
}

const invalidSkill = () => customEvaluatorError('CUSTOM_EVALUATOR_SKILL_INVALID', 'invalid-input', 'Provide one Skill folder with a valid SKILL.md and unique relative file paths.');

function listFiles(value: StoredSkill): EvaluatorSkillFile[] {
  return [...value.files].map(([path, row]) => ({ path, size: row.size, text: row.content !== undefined }));
}

function getFiles(value: StoredSkill, path?: string): EvaluatorSkillFiles {
  const files = listFiles(value);
  if (path === undefined) return { files };
  const row = value.files.get(path);
  if (!row) throw notFound();
  const maxTextLength = 128 * 1024;
  return { files, file: { path, size: row.size, isText: row.content !== undefined,
    content: row.content?.slice(0, maxTextLength), truncated: (row.content?.length ?? 0) > maxTextLength } };
}

function buildSkill(entries: readonly EvaluatorSkillUpload[]): StoredSkill {
  if (!entries.length || entries.length > 256) throw invalidSkill();
  const files = new Map<string, { size: number; content?: string }>();
  const folders = new Set<string>();
  const hashes: string[][] = [];
  for (const row of entries) {
    if (!row.path || row.path.length > 512 || /[\\:\u0000-\u001f\u007f]/u.test(row.path)) throw invalidSkill();
    const components = row.path.split('/');
    if (components.length < 2 || components.some(part => !part || part === '..' || part === '.')) throw invalidSkill();
    const [folder, ...rest] = components;
    folders.add(folder);
    const path = rest.join('/');
    if (files.has(path)) throw invalidSkill();
    let content: string | undefined;
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(row.bytes);
      if (!decoded.includes('\0')) content = decoded;
    } catch {
      // Binary files are tracked by path, size and digest for preview.
    }
    files.set(path, { size: row.bytes.byteLength, content });
    hashes.push([path, createHash('sha256').update(row.bytes).digest('hex')]);
  }
  const root = files.get('SKILL.md')?.content;
  const frontmatter = root && /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(root)?.[1];
  const name = frontmatter && /^name:\s*['"]?([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})['"]?\s*$/m.exec(frontmatter)?.[1];
  if (folders.size !== 1 || !name) throw invalidSkill();
  const digest = createHash('sha256').update(JSON.stringify(hashes.sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
  return { name, digest, files };
}

export function createCustomEvaluatorMock(): CustomEvaluatorService {
  const owners = new Map<string, Scope>();

  function scope(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let state = owners.get(key);
    if (!state) {
      state = { revision: 0, members: new Map(), stagedSkills: new Map(), savedSkills: new Map() };
      owners.set(key, state);
    }
    return state;
  }

  function snapshots(state: Scope, evaluator: CustomEvaluator): CustomEvaluator {
    if (evaluator.evaluatorType !== 'LLM' || !evaluator.llmConfig.skills) return evaluator;
    const selected: StoredSkill[] = [];
    const skills = evaluator.llmConfig.skills.map(reference => {
      if (reference.kind === 'library') return reference;
      if (reference.kind === 'snapshot') {
        const file = state.savedSkills.get(reference.snapshotHash);
        if (!file || file.name !== reference.name) throw notFound();
        return reference;
      }
      const file = state.stagedSkills.get(reference.importToken);
      if (!file || file.name !== reference.name) throw notFound();
      selected.push(file);
      return { kind: 'snapshot' as const, name: file.name, snapshotHash: file.digest };
    });
    for (const file of selected) state.savedSkills.set(file.digest, file);
    return { ...evaluator, llmConfig: { ...evaluator.llmConfig, skills } };
  }

  return {
    async stageSkill(context, entries) {
      const value = buildSkill(entries);
      const staged = scope(context).stagedSkills;
      const same = [...staged].find(([, skill]) => skill.digest === value.digest);
      const importToken = same?.[0] ?? randomUUID();
      staged.set(importToken, value);
      return { name: value.name, importToken, files: listFiles(value) };
    },
    async readStagedSkill(context, token, path) {
      const value = scope(context).stagedSkills.get(token);
      if (!value) throw notFound();
      return getFiles(value, path);
    },
    async readSavedSkill(context, id, name, version, path) {
      const state = scope(context);
      const row = view(state, id, version).selected.evaluator;
      const reference = row.evaluatorType === 'LLM' ? row.llmConfig.skills?.find(skill => skill.name === name) : undefined;
      const value = reference?.kind === 'snapshot' ? state.savedSkills.get(reference.snapshotHash) :
        reference?.kind === 'local' ? state.stagedSkills.get(reference.importToken) : undefined;
      if (!value) throw notFound();
      return getFiles(value, path);
    },
    async list(context) {
      return collection(scope(context));
    },
    async replace(context, input, expected) {
      const state = scope(context);
      checkRevision(state.revision, expected);
      const evaluators = parseCustomEvaluatorCollection({ evaluators: input });
      const members = new Map<string, EvaluatorRecord>();
      for (const evaluator of evaluators) {
        const record = state.members.get(evaluator.id);
        if (record) {
          if (JSON.stringify(latest(record).evaluator) !== JSON.stringify(evaluator)) {
            throw customEvaluatorError('CUSTOM_EVALUATOR_PUBLISH_REQUIRED', 'invalid-input', 'Publish an evaluator version to modify its definition.');
          }
          members.set(evaluator.id, record);
        } else {
          const published = { ...snapshots(state, evaluator), status: 'ready' as const };
          members.set(evaluator.id, { publishedVersion: 1, versions: [versionOf(published, 1)] });
        }
      }
      state.members = members;
      state.revision++;
      return collection(state);
    },
    async versions(context, id, version) {
      return view(scope(context), id, version);
    },
    async publish(context, id, input, expected) {
      const state = scope(context);
      checkRevision(state.revision, expected);
      const record = state.members.get(id);
      if (!record) throw notFound();
      const { evaluator, baseVersion, note } = parseCustomEvaluatorPublication(input);
      checkRevision(latest(record).version, String(baseVersion));
      if (evaluator.id !== id || [...state.members].some(([other, row]) =>
        other !== id && latest(row).evaluator.name.toLowerCase() === evaluator.name.toLowerCase())) {
        throw customEvaluatorError('CUSTOM_EVALUATOR_INVALID', 'invalid-input', 'Invalid evaluator identity or conflicting name.');
      }
      const legacyDraft = record.publishedVersion === undefined && record.versions.length === 1 &&
        baseVersion === 1 && latest(record).evaluator.status === 'draft';
      const next = legacyDraft ? baseVersion : baseVersion + 1;
      const item = versionOf({ ...snapshots(state, evaluator), status: 'ready' }, next, note);
      record.versions = legacyDraft ? [item] : [...record.versions, item];
      record.publishedVersion = next;
      state.revision++;
      return view(state, id);
    },
  };
}
