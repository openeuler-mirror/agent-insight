type SkillSourcePath = { name: string; path: string };
type SkillSourceFolder = SkillSourcePath & { children: SkillVersionFileNode[] };
export type SkillVersionFileNode = SkillSourcePath | SkillSourceFolder;

export function skillVersionFileTree(paths: string[]): SkillVersionFileNode[] {
  const roots: SkillVersionFileNode[] = [];
  const folders = new Map<string, SkillSourceFolder>();

  for (const path of new Set(paths)) {
    const parts = path.split('/');
    let children = roots;
    let prefix = '';
    for (const name of parts.slice(0, -1)) {
      prefix = prefix ? prefix + '/' + name : name;
      let folder = folders.get(prefix);
      if (!folder) {
        folder = { name, path: prefix, children: [] };
        folders.set(prefix, folder);
        children.push(folder);
      }
      children = folder.children;
    }
    children.push({ path, name: parts.at(-1)! });
  }

  const compare = (left: SkillVersionFileNode, right: SkillVersionFileNode) =>
    Number('children' in right) - Number('children' in left) || left.name.localeCompare(right.name);
  roots.sort(compare);
  for (const folder of folders.values()) folder.children.sort(compare);
  return roots;
}
