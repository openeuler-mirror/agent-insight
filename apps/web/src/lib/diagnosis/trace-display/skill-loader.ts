export function isSkillLoaderToolName(name: string) { return new Set(['skill', 'load_skill', 'skill_view', 'skill_tool']).has(name.trim().toLowerCase()); }
