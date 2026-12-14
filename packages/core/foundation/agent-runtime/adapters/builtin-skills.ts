import { readFileSync } from 'node:fs';

const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const resourcePath = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md$/;
const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export interface BuiltinSkill {
  readonly directory: URL;
  readonly instructions: string;
}

export function loadBuiltinSkills<Key extends string>(directory: URL, registry: Record<Key, string>): Record<Key, BuiltinSkill> {
  const entries = Object.entries<string>(registry).map(([name, resource]) => {
    if (!skillName.test(name) || !resourcePath.test(resource)) throw new Error('Invalid builtin Skill entry: ' + name);
    const root = new URL(name + '/', directory);
    const markdown = readFileSync(new URL('SKILL.md', root), 'utf8');
    const metadata = frontMatter.exec(markdown);
    if (!metadata || /^name:\s*([a-z0-9-]+)\s*$/m.exec(metadata[1])?.[1] !== name) {
      throw new Error('Invalid SKILL.md for builtin Skill: ' + name);
    }
    const instructions = (resource === 'SKILL.md' ? markdown.slice(metadata[0].length) :
      readFileSync(new URL(resource, root), 'utf8')).trim();
    if (!instructions) throw new Error('Empty instructions for builtin Skill: ' + name);
    return [name, { directory: root, instructions }] as const;
  });
  return Object.fromEntries(entries) as Record<Key, BuiltinSkill>;
}
