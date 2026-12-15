export type ToolArgumentType = 'text' | 'number' | 'boolean' | 'null' | 'json';
export type ToolArgumentValue = string | number | boolean | null | Record<string, unknown> | unknown[];

export interface RequiredTool {
  name: string;
  arguments?: Record<string, ToolArgumentValue>;
}

function argumentValue(type: FormDataEntryValue | null, raw: string): ToolArgumentValue {
  switch (type) {
    case 'text': return raw;
    case 'null': return null;
    case 'boolean':
      if (raw === 'true' || raw === 'false') return raw === 'true';
      break;
    case 'number':
      if (raw.trim() && Number.isFinite(Number(raw))) return Number(raw);
      break;
    case 'json': {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown> | unknown[];
      break;
    }
  }
  throw new Error('Invalid tool argument');
}

export function readRequiredTools(form: FormData, turnId: string): RequiredTool[] {
  return form.getAll(turnId + ':tool').map(id => {
    const tool = turnId + ':tool:' + id;
    const name = String(form.get(tool + ':name') ?? '').trim();
    if (!name) throw new Error('Tool name required');
    const keys = new Set<string>();
    const entries = form.getAll(tool + ':argument').map(id => {
      const argument = tool + ':' + id;
      const key = String(form.get(argument + ':key') ?? '').trim();
      if (!key || keys.has(key)) throw new Error('Duplicate tool argument or missing name');
      keys.add(key);
      return [key, argumentValue(form.get(argument + ':type'), String(form.get(argument + ':value') ?? ''))] as const;
    });
    return { name, ...(entries.length > 0 && { arguments: Object.fromEntries(entries) }) };
  });
}
