import { parseDocument } from 'yaml';
import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactStore } from '../../foundation/storage/interfaces/artifacts/store';
import { evaluatorSkillPackageLimit } from '../interfaces/custom-evaluator-service';
import type {
  CustomEvaluator, CustomEvaluatorService, EvaluationSkillReference, EvaluatorSkillFile, EvaluatorSkillUpload,
} from '../interfaces/custom-evaluator-service';
import { customEvaluatorError, parseCustomEvaluatorCollection, parseCustomEvaluatorPublication } from '../validation/custom-evaluator-input';
import type { EvaluatorVersions, EvaluatorCatalogueRecords, AssetRecord } from '../interfaces/internal/custom-evaluator-catalogue';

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
const expiredSkill = () => customEvaluatorError('CUSTOM_EVALUATOR_SKILL_IMPORT_EXPIRED', 'gone', 'The Skill import expired. Import the folder again.');
const skillInstructionLimit = 64 * 1024;
const importTtlMs = 24 * 60 * 60 * 1000;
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
    const canonical = path.normalize('NFC').toLowerCase();
    if (folder !== root || paths.has(canonical) || (canonical.endsWith('/skill.md'))) throw invalidSkill();
    paths.add(canonical);
    size += bytes.byteLength;
    if (size > evaluatorSkillPackageLimit) throw invalidSkill();
    return { path, bytes: Buffer.from(bytes).toString('base64') };
  }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  for (const path of paths) {
    const components = path.split('/');
    if (components.slice(1).some((_, index) => paths.has(components.slice(0, index + 1).join('/')))) throw invalidSkill();
  }
  const root = files.find(file => file.path === 'SKILL.md');
  const bytes = root && Buffer.from(root.bytes, 'base64');
  const markdown = bytes && bytes.length <= skillInstructionLimit && decodeText(bytes);
  const frontmatter = markdown && /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown)?.[1];
  const document = frontmatter && parseDocument(frontmatter);
  const name = document && !document.errors.length && document.get('name');
  if (typeof name !== 'string' || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw invalidSkill();
  const packed = Buffer.from(JSON.stringify(files));
  return { name, folder: folder!, files, packed, digest: createHash('sha256').update(packed).digest('hex') };
}

function fileView(files: readonly SkillFile[], path?: string) {
  const rows = files.map(({ path, bytes }) => ({ path, buffer: Buffer.from(bytes, 'base64') }));
  const decoded = rows.map(({ path, buffer }) => ({ path, buffer, content: decodeText(buffer) }));
  const listing: EvaluatorSkillFile[] = decoded.map(file => ({ path: file.path, size: file.buffer.byteLength, text: file.content !== undefined }));
  if (path === undefined) return { files: listing };
  const selected = decoded.find(item => item.path === path);
  if (!selected) throw notFound();
  const size = selected.buffer.byteLength;
  const maxText = 512 * 1024;
  const truncated = selected.content !== undefined && size > maxText;
  return { files: listing, file: { path, size, isText: selected.content !== undefined,
    content: truncated ? new TextDecoder().decode(selected.buffer.subarray(0, maxText), { stream: true }) : selected.content, truncated } };
}

export function createCustomEvaluatorCatalogue(records: EvaluatorCatalogueRecords, artifacts: ArtifactStore,
  readLibrary?: (context: WorkspaceContext, skill: Extract<EvaluationSkillReference, { kind: 'library' }>) => Promise<readonly EvaluatorSkillUpload[]>): CustomEvaluatorService {
  async function stagedAsset(context: WorkspaceContext, token: string) {
    const staged = await records.stagedSkill(context, token);
    if (!staged || staged.expiresAt <= Date.now()) throw expiredSkill();
    const asset = await records.asset(context, 'digest', staged.digest);
    if (!asset) throw notFound();
    return { asset, folder: staged.folder };
  }

  async function linked(context: WorkspaceContext, evaluator: CustomEvaluator, previous?: CustomEvaluator): Promise<CustomEvaluator> {
    if (evaluator.evaluatorType !== 'LLM') return evaluator;
    const prior = previous?.evaluatorType === 'LLM' ? previous.llmConfig.skills : undefined;
    const references = evaluator.llmConfig.skills ?? prior;
    if (!references) return evaluator;
    if (new Set(references.map(skill => skill.name)).size !== references.length) throw invalidSkill();
    let instructions = 0;
    const skills: EvaluationSkillReference[] = [];
    for (const reference of references) {
      if (reference.kind === 'library') {
        if (!readLibrary) throw invalidSkill();
        const skill = buildSkill(await readLibrary(context, reference));
        if (skill.name !== reference.name) throw invalidSkill();
        const asset = await storeSkill(context, skill);
        instructions += instructionBytes(skill.files);
        skills.push({ kind: 'snapshot', name: asset.name, snapshotHash: asset.digest,
          source: { kind: 'library', version: reference.version, sourceOwner: reference.sourceOwner } });
      } else if (reference.kind === 'local') {
        const wasSaved = prior?.some(item => item.kind === 'local' && item.name === reference.name && item.importToken === reference.importToken);
        const staged = wasSaved ? undefined : await stagedAsset(context, reference.importToken);
        const asset = staged?.asset ?? await records.asset(context, 'token', reference.importToken);
        if (!asset || asset.name !== reference.name) throw notFound();
        instructions += instructionBytes(await readFiles(context, asset));
        skills.push({ kind: 'snapshot', name: asset.name, snapshotHash: asset.digest, source: { kind: 'local', folder: staged?.folder } });
      } else {
        const saved = prior?.find(item => item.kind === 'snapshot' && item.name === reference.name && item.snapshotHash === reference.snapshotHash);
        if (!saved) throw invalidSkill();
        instructions += instructionBytes(await readFiles(context, await records.asset(context, 'digest', reference.snapshotHash)));
        skills.push(saved);
      }
      if (instructions > skillInstructionLimit) throw invalidSkill();
    }
    return { ...evaluator, llmConfig: { ...evaluator.llmConfig, skills } };
  }

  function instructionBytes(files: readonly SkillFile[]) {
    const main = files.find(file => file.path === 'SKILL.md');
    if (!main) throw invalidSkill();
    return Buffer.from(main.bytes, 'base64').length;
  }

  async function readFiles(context: WorkspaceContext, asset: AssetRecord | undefined) {
    if (!asset) throw notFound();
    const parts: Buffer[] = [];
    for await (const part of await artifacts.read(context, asset.artifact)) parts.push(Buffer.from(part));
    const bytes = Buffer.concat(parts);
    if (createHash('sha256').update(bytes).digest('hex') !== asset.digest) throw new Error('Evaluator Skill asset digest mismatch');
    return JSON.parse(bytes.toString('utf8')) as SkillFile[];
  }

  async function savedSkillAsset(ctx: WorkspaceContext, id: string, name: string, version?: string) {
    const state = await records.read(ctx);
    const { selected } = detail(new Map(state.entries).get(id), state.revision, version);
    const evaluator = selected.evaluator;
    const reference = evaluator.evaluatorType === 'LLM' && evaluator.llmConfig.skills?.find(skill => skill.name === name);
    return reference && reference.kind === 'snapshot' ? records.asset(ctx, 'digest', reference.snapshotHash)
      : reference && reference.kind === 'local' ? records.asset(ctx, 'token', reference.importToken) : undefined;
  }

  function summary(entries: readonly [string, EvaluatorVersions][], revision: string) {
    return { revision, evaluators: entries.map(([, row]) => latest(row).evaluator) };
  }

  async function storeSkill(ctx: WorkspaceContext, value: ReturnType<typeof buildSkill>) {
    const saved = await records.asset(ctx, 'digest', value.digest);
    if (saved) return saved;
    const artifact = await artifacts.put(ctx, (async function* () { yield value.packed; })());
    return records.saveAsset(ctx, { name: value.name, digest: value.digest, importToken: randomUUID(), artifact });
  }

  return {
    async stageSkill(context, entries) {
      const value = buildSkill(entries);
      const ctx = scope(context);
      const asset = await storeSkill(ctx, value);
      const importToken = randomUUID();
      const now = Date.now();
      await records.stageSkill(ctx, importToken, asset.digest, value.folder, now, now + importTtlMs);
      return { name: asset.name, importToken, files: fileView(value.files).files };
    },
    async readStagedSkill(context, token, path) {
      const ctx = scope(context);
      return fileView(await readFiles(ctx, (await stagedAsset(ctx, token)).asset), path);
    },
    async readSavedSkill(context, id, name, version, path) {
      const ctx = scope(context);
      return fileView(await readFiles(ctx, await savedSkillAsset(ctx, id, name, version)), path);
    },
    async readExecutionSkill(context, id, name, version) {
      const ctx = scope(context);
      return (await readFiles(ctx, await savedSkillAsset(ctx, id, name, version)))
        .map(file => ({ path: file.path, bytes: Buffer.from(file.bytes, 'base64') }));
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
          const published = { ...await linked(ctx, evaluator), status: 'ready' as const };
          return [evaluator.id, { publishedVersion: 1, versions: [{ id: 'v1', version: 1, evaluator: published }] }];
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
      const legacyDraft = record.publishedVersion === undefined && record.versions.length === 1 &&
        baseVersion === 1 && latest(record).evaluator.status === 'draft';
      const next = legacyDraft ? baseVersion : baseVersion + 1;
      const item = { id: 'v' + next, version: next, evaluator: { ...await linked(ctx, evaluator, latest(record).evaluator), status: 'ready' as const }, note };
      const updated = { publishedVersion: next, versions: legacyDraft ? [item] : [...record.versions, item] };
      current.set(id, updated);
      const revision = await records.compareAndSet(ctx, expected, [...current]);
      if (!revision) throw conflict();
      return detail(updated, revision);
    },
  };
}
