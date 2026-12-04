import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../foundation/storage/storage-interfaces/artifacts';
import type {
  CustomEvaluator, CustomEvaluatorService, CustomEvaluatorVersion, EvaluatorSkillFile, EvaluatorSkillUpload,
} from '../interfaces/custom-evaluator-service';
import { customEvaluatorError, parseCustomEvaluatorCollection, parseCustomEvaluatorPublication } from '../validation/custom-evaluator-input';

export interface EvaluatorVersions {
  versions: CustomEvaluatorVersion[];
  publishedVersion?: number;
}

export interface AssetRecord {
  readonly digest: string;
  readonly importToken: string;
  readonly name: string;
  readonly artifact: ArtifactRef;
}

export interface EvaluatorCatalogueRecords {
  read(context: WorkspaceContext): Promise<{ revision: string; entries: [string, EvaluatorVersions][] }>;
  compareAndSet(context: WorkspaceContext, revision: string, entries: readonly [string, EvaluatorVersions][]): Promise<string | undefined>;
  asset(context: WorkspaceContext, kind: 'token' | 'digest', selector: string): Promise<AssetRecord | undefined>;
  saveAsset(context: WorkspaceContext, record: AssetRecord): Promise<AssetRecord>;
}

function scope(context: CallContext): WorkspaceContext {
  if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
    throw customEvaluatorError('PROJECT_FORBIDDEN', 'forbidden', 'Workspace authorization is required.');
  }
  return { ...context, workspaceId: context.workspaceId };
}

const notFound = () => customEvaluatorError('CUSTOM_EVALUATOR_NOT_FOUND', 'not-found', 'Custom evaluator, version or Skill not found.');
const conflict = () => customEvaluatorError('CUSTOM_EVALUATOR_REVISION_CONFLICT', 'conflict',
  'The custom evaluator catalog changed. Read the current revision before retrying.');
const invalidSkill = () => customEvaluatorError('CUSTOM_EVALUATOR_SKILL_INVALID', 'invalid-input',
  'Provide one Skill folder with a valid SKILL.md and unique relative file paths.');
const latest = (row: EvaluatorVersions) => row.versions.at(-1)!;

function detail(row: EvaluatorVersions | undefined, revision: string, version?: string) {
  if (!row) throw notFound();
  const current = latest(row);
  const selected = version === undefined ? current : row.versions.find(item => item.id === version || String(item.version) === version);
  if (!selected) throw notFound();
  return {
    revision, readOnly: selected !== current, selected, publishedVersion: row.publishedVersion,
    versions: [...row.versions].reverse().map(({ id, version, note }) => ({ id, version, note })),
  };
}

interface SkillFile {
  path: string;
  bytes: string;
}

function decodeText(bytes: Buffer) {
  try {
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return value.includes('\0') ? undefined : value;
  } catch {
    return undefined;
  }
}

function buildSkill(entries: readonly EvaluatorSkillUpload[]) {
  if (!entries.length || entries.length > 256) throw invalidSkill();
  let folder: string | undefined;
  let size = 0;
  const paths = new Set<string>();
  const files = entries.map(({ path: supplied, bytes }): SkillFile => {
    if (!supplied || supplied.length > 512 || /[\\:\u0000-\u001f\u007f]/u.test(supplied)) throw invalidSkill();
    const components = supplied.split('/');
    if (components.length < 2 || components.some(part => !part || part === '.' || part === '..')) throw invalidSkill();
    const [root, ...rest] = components;
    const path = rest.join('/');
    folder ??= root;
    if (folder !== root || paths.has(path)) throw invalidSkill();
    paths.add(path);
    size += bytes.byteLength;
    if (size > 64 * 1024 * 1024) throw invalidSkill();
    return { path, bytes: Buffer.from(bytes).toString('base64') };
  }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const root = files.find(file => file.path === 'SKILL.md');
  const markdown = root && decodeText(Buffer.from(root.bytes, 'base64'));
  const frontmatter = markdown && /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown)?.[1];
  const name = frontmatter && /^name:\s*['"]?([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})['"]?\s*$/mu.exec(frontmatter)?.[1];
  if (!name) throw invalidSkill();
  const packed = Buffer.from(JSON.stringify(files));
  return { name, files, packed, digest: createHash('sha256').update(packed).digest('hex') };
}

function fileView(files: readonly SkillFile[], path?: string) {
  const rows = files.map(({ path, bytes }) => ({ path, buffer: Buffer.from(bytes, 'base64') }));
  const decoded = rows.map(({ path, buffer }) => ({ path, buffer, content: decodeText(buffer) }));
  const listing: EvaluatorSkillFile[] = decoded.map(file => ({ path: file.path, size: file.buffer.byteLength, text: file.content !== undefined }));
  if (path === undefined) return { files: listing };
  const selected = decoded.find(item => item.path === path);
  if (!selected) throw notFound();
  const size = selected.buffer.byteLength;
  const maxText = 128 * 1024;
  return { files: listing, file: { path, size, isText: selected.content !== undefined,
    content: selected.content?.slice(0, maxText), truncated: (selected.content?.length ?? 0) > maxText } };
}

export function createCustomEvaluatorCatalogue(records: EvaluatorCatalogueRecords, artifacts: ArtifactStore): CustomEvaluatorService {
  async function linked(context: WorkspaceContext, evaluator: CustomEvaluator, publishing: boolean): Promise<CustomEvaluator> {
    if (evaluator.evaluatorType !== 'LLM' || !evaluator.llmConfig.skills) return evaluator;
    const skills = await Promise.all(evaluator.llmConfig.skills.map(async reference => {
      if (reference.kind === 'library') return reference;
      const asset = reference.kind === 'local' ? await records.asset(context, 'token', reference.importToken)
        : await records.asset(context, 'digest', reference.snapshotHash);
      if (!asset || asset.name !== reference.name) throw notFound();
      return publishing ? { kind: 'snapshot' as const, name: asset.name, snapshotHash: asset.digest } : reference;
    }));
    return { ...evaluator, llmConfig: { ...evaluator.llmConfig, skills } };
  }

  async function readFiles(context: WorkspaceContext, asset: AssetRecord | undefined, path?: string) {
    if (!asset) throw notFound();
    const parts: Buffer[] = [];
    for await (const part of await artifacts.read(context, asset.artifact)) parts.push(Buffer.from(part));
    const bytes = Buffer.concat(parts);
    if (createHash('sha256').update(bytes).digest('hex') !== asset.digest) throw new Error('Evaluator Skill asset digest mismatch');
    return fileView(JSON.parse(bytes.toString('utf8')) as SkillFile[], path);
  }

  function summary(entries: readonly [string, EvaluatorVersions][], revision: string) {
    return { revision, evaluators: entries.map(([, row]) => latest(row).evaluator) };
  }

  return {
    async stageSkill(context, entries) {
      const ctx = scope(context);
      const value = buildSkill(entries);
      const saved = await records.asset(ctx, 'digest', value.digest);
      if (saved) return { name: saved.name, importToken: saved.importToken, files: fileView(value.files).files };
      const artifact = await artifacts.put(ctx, (async function* () { yield value.packed; })());
      const row = await records.saveAsset(ctx, { name: value.name, digest: value.digest, importToken: randomUUID(), artifact });
      return { name: row.name, importToken: row.importToken, files: fileView(value.files).files };
    },
    async readStagedSkill(context, token, path) {
      const ctx = scope(context);
      return readFiles(ctx, await records.asset(ctx, 'token', token), path);
    },
    async readSavedSkill(context, id, name, version, path) {
      const ctx = scope(context);
      const state = await records.read(ctx);
      const { selected } = detail(new Map(state.entries).get(id), state.revision, version);
      const evaluator = selected.evaluator;
      const reference = evaluator.evaluatorType === 'LLM' && evaluator.llmConfig.skills?.find(skill => skill.name === name);
      const asset = reference && reference.kind === 'snapshot' ? await records.asset(ctx, 'digest', reference.snapshotHash)
        : reference && reference.kind === 'local' ? await records.asset(ctx, 'token', reference.importToken) : undefined;
      return readFiles(ctx, asset, path);
    },
    async list(context) {
      const state = await records.read(scope(context));
      return summary(state.entries, state.revision);
    },
    async replace(context, input, expected) {
      const ctx = scope(context);
      const state = await records.read(ctx);
      if (state.revision !== expected) throw conflict();
      const current = new Map(state.entries);
      const entries: [string, EvaluatorVersions][] = await Promise.all(parseCustomEvaluatorCollection({ evaluators: input })
        .map(async evaluator => {
          const existing = current.get(evaluator.id);
          if (existing) {
            if (JSON.stringify(latest(existing).evaluator) !== JSON.stringify(evaluator)) {
              throw customEvaluatorError('CUSTOM_EVALUATOR_PUBLISH_REQUIRED', 'invalid-input', 'Publish an evaluator version to modify its definition.');
            }
            return [evaluator.id, existing];
          }
          if (evaluator.status !== 'draft') throw customEvaluatorError('CUSTOM_EVALUATOR_DRAFT_REQUIRED', 'invalid-input', 'Create the evaluator as a draft first.');
          return [evaluator.id, { versions: [{ id: 'v1', version: 1, evaluator: await linked(ctx, evaluator, false) }] }];
        }));
      const revision = await records.compareAndSet(ctx, expected, entries);
      if (!revision) throw conflict();
      return summary(entries, revision);
    },
    async versions(context, id, version) {
      const state = await records.read(scope(context));
      return detail(new Map(state.entries).get(id), state.revision, version);
    },
    async publish(context, id, input, expected) {
      const ctx = scope(context);
      const state = await records.read(ctx);
      if (state.revision !== expected) throw conflict();
      const current = new Map(state.entries);
      const record = current.get(id);
      if (!record) throw notFound();
      const { evaluator, baseVersion, note } = parseCustomEvaluatorPublication(input);
      if (latest(record).version !== baseVersion) throw conflict();
      if (evaluator.id !== id || [...current].some(([other, row]) => other !== id && latest(row).evaluator.name.toLowerCase() === evaluator.name.toLowerCase())) {
        throw customEvaluatorError('CUSTOM_EVALUATOR_INVALID', 'invalid-input', 'Invalid evaluator identity or conflicting name.');
      }
      const next = baseVersion + 1;
      const item = { id: 'v' + next, version: next, evaluator: { ...await linked(ctx, evaluator, true), status: 'ready' as const }, note };
      const updated = { publishedVersion: next, versions: [...record.versions, item] };
      current.set(id, updated);
      const revision = await records.compareAndSet(ctx, expected, [...current]);
      if (!revision) throw conflict();
      return detail(updated, revision);
    },
  };
}
