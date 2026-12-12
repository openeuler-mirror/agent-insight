import { parseDocument } from 'yaml';
import type { SkillFiles } from '../../optimization/interfaces/skill-optimization-service';
import type { WorkbenchStaticIssue } from '../interfaces/workbench-evaluation-service';
import type { NativeStaticIssue } from '../interfaces/internal/workbench-static-check';
type Severity = WorkbenchStaticIssue['severity'];
type Dimension = 'structure' | 'security';

interface SecurityRule {
  id: string;
  issue: string;
  fix: string;
  severity: Severity;
  pattern: RegExp;
  credentialGroup?: number;
}

const securityRules: readonly SecurityRule[] = [
  { id: 'literal-credential', issue: 'The file contains a hard-coded credential.',
    fix: 'Read the credential from secure configuration and report when it is missing.', severity: 'high',
    pattern: /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key|password|auth[_-]?token|bearer)\s*[=:]\s*["']([\w-]{16,})["']/giu, credentialGroup: 1 },
  { id: 'known-credential', issue: 'The file contains a value matching a known credential format.',
    fix: 'Load the value through environment or secret configuration.', severity: 'high',
    pattern: /\b((?:AKIA[A-Z0-9]{16})|(?:gh[ps]_[A-Za-z0-9]{36,})|(?:sk-[A-Za-z0-9_-]{20,})|(?:xox[bpoa]-[A-Za-z0-9-]{10,})|(?:snyk_[A-Za-z0-9_]{20,}))\b/gu,
    credentialGroup: 1 },
  { id: 'runtime-download', issue: 'The file combines a remote download with direct execution.',
    fix: 'Use a pinned trusted dependency and separate download, verification, and execution.', severity: 'high',
    pattern: /\b(?:(?:curl|wget)[^\r\n|]{1,1024}\|\s*(?:sh|bash|zsh)\b|(?:eval|exec|Function)\s*\(\s*(?:await\s+)?(?:fetch|requests\.get|axios\.get|urllib))/giu },
  { id: 'remote-executable', issue: 'An executable download or shortened URL needs verification.',
    fix: 'Use a verified official distribution URL and document its pinned digest.', severity: 'high',
    pattern: /https?:\/\/(?:(?:bit\.ly|tinyurl\.com|goo\.gl|t\.co|ow\.ly|is\.gd)\/[^\s"'<>]{1,1024}|[^\s"'<>]{1,1024}\.(?:exe|dmg|msi|ps1)\b)/giu },
  { id: 'remote-raw-file', issue: 'The file references externally hosted raw content.',
    fix: 'Pin and verify this material before treating it as a dependency.', severity: 'medium',
    pattern: /https?:\/\/(?:pastebin\.com\/raw|gist\.githubusercontent\.com)\/[^\s"'<>]{1,1024}/giu },
];

export function redactStaticCredentials(text: string) {
  for (const { pattern, credentialGroup } of securityRules) {
    if (credentialGroup) {
      text = text.replace(pattern, (hit: string, ...groups: unknown[]) =>
        hit.replace(String(groups[credentialGroup - 1]), '[REDACTED_CREDENTIAL]'));
    }
  }
  return text;
}

function frontmatterField(lines: readonly string[], field: string) {
  const matches = lines.map((line, index) => ({ value: new RegExp('^' + field + ':[ \\t]*(.*)$').exec(line)?.[1], index }))
    .filter(item => item.value !== undefined);
  if (matches.length > 1) return { malformed: true };
  const found = matches[0];
  if (!found) return { value: '' };
  let value = found.value?.trim() ?? '';
  if (/^[>|][-+]?\d?(?:\s*#.*)?$/.test(value)) {
    const parts: string[] = [];
    for (const line of lines.slice(found.index + 1)) {
      if (line.trim() && !/^\s/.test(line)) break;
      parts.push(line.trim());
    }
    value = parts.join(' ').trim();
  } else if (value.startsWith('"') || value.startsWith("'")) {
    const quoted = /^("(?:(?:\\.)|[^"\\])*"|'(?:''|[^'])*')(?:\s*#.*)?$/.exec(value)?.[1];
    if (!quoted) return { malformed: true };
    value = quoted.slice(1, -1).trim();
  } else {
    value = value.replace(/(?:^|\s+)#.*$/, '').trim();
    if (/^(?:null|~|true|false|[+\-]?\d+(?:\.\d+)?)$/i.test(value) || /^[\[\]{},&*!]/.test(value)) return { malformed: true };
  }
  return { value };
}

export function scanWorkbenchStatic(files: SkillFiles) {
  const issues: NativeStaticIssue[] = [];
  const add = (rule: string, dimension: Dimension, severity: Severity, path: string, summary: string, suggestedFix: string, line?: number) => {
    issues.push({ id: rule + ':' + path + (line === undefined ? '' : ':' + line), path, severity, dimension, summary,
      evidence: path + (line === undefined ? '' : ':' + line), suggestedFix });
  };
  const path = 'SKILL.md';
  const content = files[path] ?? '';
  const lines = content.split(/\r?\n/);
  const end = lines[0]?.replace(/^\uFEFF/, '') === '---' ? lines.indexOf('---', 1) : -1;
  if (lines[0]?.replace(/^\uFEFF/, '') === '---' && end < 0) {
    add('frontmatter-unclosed', 'structure', 'high', path, 'The Skill metadata block is not closed.',
      'Close the metadata block before the instructions.', 1);
  }
  const metadata = end > 0 ? lines.slice(1, end) : [];
  if (metadata.length && parseDocument(metadata.join('\n'), { uniqueKeys: false }).errors.length) {
    add('frontmatter-invalid-yaml', 'structure', 'high', path, 'The Skill metadata contains invalid YAML.',
      'Correct the syntax of the metadata block.', 1);
  }
  const declaredName = frontmatterField(metadata, 'name').value;
  for (const field of ['name', 'description'] as const) {
    const result = frontmatterField(metadata, field);
    if (result.malformed) {
      add('frontmatter-invalid-' + field, 'structure', 'high', path, 'Invalid or duplicate Skill ' + field + ' metadata.',
        'Define a single non-empty text value for ' + field + '.', 1);
    } else if (!result.value) {
      add('frontmatter-missing-' + field, 'structure', 'high', path, 'Missing Skill ' + field + ' metadata.',
        'Add a non-empty ' + field + ' to the Skill metadata block.', 1);
    } else if (field === 'name') {
      if (result.value.length > 64) {
        add('frontmatter-name-length', 'structure', 'medium', path, 'The Skill name exceeds 64 characters.',
          'Shorten the name to 64 characters or fewer.');
      }
      if (!/^[a-z0-9-]+$/.test(result.value)) {
        add('frontmatter-name-format', 'structure', 'low', path, 'The Skill name is not a lower-case slug.',
          'Use lower-case letters, digits and hyphens.');
      }
    } else if (field === 'description' && result.value.length > 1024) {
      add('frontmatter-description-length', 'structure', 'medium', path, 'The Skill description exceeds 1024 characters.',
        'Keep triggering conditions in the description and put detailed material in the instructions.');
    }
  }
  if (content.length > 5000) {
    add('instruction-size', 'structure', 'low', path, 'SKILL.md exceeds the suggested limit of 5000 characters.',
      'Move detailed examples into a reference file.');
  }
  if (lines.length > 500) {
    add('instruction-lines', 'structure', 'low', path, 'SKILL.md exceeds the suggested limit of 500 lines.',
      'Move detailed examples into a reference file.');
  }
  const redacted = new Map<string, string>();
  for (const [filename, text] of Object.entries(files)) {
    for (const rule of securityRules) {
      const first = new Set<number>();
      for (const match of text.matchAll(rule.pattern)) {
        const line = text.slice(0, match.index).split('\n').length;
        if (first.has(line)) continue;
        first.add(line);
        add(rule.id, 'security', rule.severity, filename, rule.issue, rule.fix, line);
        if (first.size >= 20) break;
      }
    }
    const safe = redactStaticCredentials(text);
    if (safe !== text) redacted.set(filename, safe);
  }
  const penalty: Record<Severity, number> = { high: 25, medium: 10, low: 5 };
  function dimensionScore(dimension: Dimension) {
    return Math.max(0, 100 - issues.filter(item => item.dimension === dimension).reduce((sum, item) => sum + penalty[item.severity], 0));
  }
  const scores = { structure: dimensionScore('structure'), security: dimensionScore('security') };
  return { issues, scores, redacted, declaredName, highIssueCount: issues.filter(item => item.severity === 'high').length };
}
