import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export interface OpenCodeSkillEvidence {
  name: string;
  version: number;
  contentSha256: string;
}

export interface NativeSkillMetadata {
  name?: unknown;
  directory?: unknown;
  truncated?: unknown;
}

const maxSkillBytes = 256 * 1024;
const skillNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/;

export async function readOpenCodeSkillEvidence(requested: unknown, output: string, metadata?: NativeSkillMetadata,
  pinned?: OpenCodeSkillEvidence & { directory: string }): Promise<OpenCodeSkillEvidence | undefined> {
  const { name, directory, truncated } = metadata ?? {};
  if (typeof name !== 'string' || !skillNamePattern.test(name) || name !== requested || truncated !== false ||
      typeof directory !== 'string' || !isAbsolute(directory) || /[\r\n\0]/.test(directory)) return;
  if (pinned && (directory !== pinned.directory || name !== pinned.name)) return;
  const prefix = `<skill_content name="${name}">\n# Skill: ${name}\n\n`;
  const suffix = `\n\nBase directory for this skill: ${directory}\nRelative paths in this skill `;
  if (!output.startsWith(prefix) || !output.endsWith('</skill_content>')) return;
  const boundary = output.lastIndexOf(suffix);
  if (boundary < prefix.length) return;

  try {
    const file = await open(join(directory, 'SKILL.md'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > maxSkillBytes) return;
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead !== stat.size) return;
      const source = buffer.subarray(0, bytesRead);
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(source);
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(markdown);
      if (!frontmatter || frontmatter[2].trim().replaceAll('\r\n', '\n') !== output.slice(prefix.length, boundary).trim().replaceAll('\r\n', '\n')) return;
      const contentSha256 = createHash('sha256').update(source).digest('hex');
      if (pinned) return contentSha256 === pinned.contentSha256 ? { name, contentSha256, version: pinned.version } : undefined;
      const fields = [...frontmatter[1].matchAll(/^version[ \t]*:([^\r\n]*)/gm)];
      if (fields.length !== 1) return;
      const literal = /^[ \t]*(?:"([1-9]\d*)"|'([1-9]\d*)'|([1-9]\d*))(?:[ \t]+#.*)?[ \t]*$/.exec(fields[0][1]);
      const version = Number(literal?.[1] ?? literal?.[2] ?? literal?.[3]);
      if (!Number.isSafeInteger(version) || version > 2147483647) return;
      return { name, version, contentSha256 };
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}
