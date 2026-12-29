import type { SkillFlow } from '../interfaces/skill-optimization-service';
import { skillWorkspaceError } from '../validation/skill-workspace-input';

export function readMarkdownSkillFlow(content: string, timestamp: string): Extract<SkillFlow, { parsed: true }> {
  const parsed = optionalMarkdownSkillFlow(content, timestamp);
  if (!parsed.parsed) {
    throw skillWorkspaceError('FLOW_STEPS_NOT_FOUND', 'invalid-input', 'SKILL.md has no ordered procedure to convert into a flow.');
  }
  return parsed;
}

export function optionalMarkdownSkillFlow(content: string, timestamp: string): SkillFlow {
  let delimiter = '';
  const steps: Extract<SkillFlow, { parsed: true }>['flow']['steps'] = [];
  for (const line of content.split(/\r?\n/u)) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (!delimiter) delimiter = fence;
      else if (fence[0] === delimiter[0] && fence.length >= delimiter.length) delimiter = '';
      continue;
    }
    if (delimiter) continue;
    const instruction = /^\s{0,3}\d{1,9}[.)]\s+(.+)$/u.exec(line)?.[1]?.trim().slice(0, 1024);
    if (instruction) steps.push({ id: 'step-' + (steps.length + 1), name: instruction, description: instruction, type: 'action' });
    if (steps.length >= 128) break;
  }
  if (!steps.length) return { parsed: false };
  const declaredTitle = /^#\s+(.+)$/mu.exec(content)?.[1]?.trim().slice(0, 256);
  const summary = declaredTitle || 'Ordered steps in SKILL.md';
  const nodes = steps.map(step => '  ' + step.id.replace('-', '') + '["' + step.description.replace(/[^\p{L}\p{N} .,!?:;_()/+-]+/gu, ' ') + '"]');
  const edges = steps.slice(1).map((step, index) => '  step' + (index + 1) + ' --> ' + step.id.replace('-', ''));
  return { parsed: true, parsedAt: timestamp, flow: { summary, steps }, mermaidCode: ['flowchart TD', ...nodes, ...edges].join('\n') };
}
