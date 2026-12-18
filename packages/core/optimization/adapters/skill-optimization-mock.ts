import { randomUUID } from 'node:crypto';
import type { CallContext } from '../../foundation/common/context/call-context';
import {
  filesDigest, invalid, missing, optimizationSessionKey, skillFiles, skillName, skillWorkspaceError,
} from '../validation/skill-workspace-input';
import type {
  CandidateRetest, EnterpriseSkillSync, OptimizationPlan, OptimizationPoint, OptimizationSession, SkillCandidate, SkillDraft, SkillFiles,
  SkillFlow, SkillIteration, SkillOptimizationWorkspace, SkillPublication, SkillSummary, SkillVersionSummary,
} from '../interfaces/skill-optimization-service';
import { archiveSkill } from './skill-archive';
import { selectedDiagnosisFindings } from '../application/skill-candidates';

interface StoredVersion {
  summary: SkillVersionSummary;
  files: SkillFiles;
  flow?: SkillFlow;
}
interface StoredSkill {
  id: string;
  name: string;
  description: string;
  activeVersion: number;
  latest: number;
  uploaded: boolean;
  origin: 'uploaded' | 'generated';
  versions: Map<number, StoredVersion>;
}
interface StoredSession {
  value: OptimizationSession;
  plan?: OptimizationPlan;
  applied: Map<number, SkillPublication>;
}
interface StoredCandidate {
  skillName: string;
  sessionId: string;
  value: SkillCandidate;
  files: SkillFiles;
  publication?: SkillPublication;
}
interface Scope {
  skills: Map<string, StoredSkill>;
  sessions: Map<string, StoredSession>;
  candidates: Map<string, StoredCandidate>;
  points: Map<string, OptimizationPoint[]>;
  operations: Map<string, { input: string; id: string }>;
  enterprise?: EnterpriseSkillSync;
}

export const optimizationMockSkill = 'optimization-mock-example';
const fixture: SkillFiles = {
  'SKILL.md': '---\nname: optimization-mock-example\ndescription: Mock order lookup\n---\n\n# Order lookup\n\n1. Read the order identifier.\n2. Present the status.\n',
  'references/example.md': '# Example\nReturn the status for the requested order.',
};
const id = (kind: string) => 'mock-optimization-' + kind + '-' + randomUUID();
const conflict = (message: string) => skillWorkspaceError('STATE_CONFLICT', 'conflict', message);

function described(name: string, files: SkillFiles) {
  return /^description:\s*([^\r\n]+)/m.exec(files['SKILL.md'])?.[1]?.trim() ?? name;
}

function summary(skill: StoredSkill): SkillSummary {
  return { name: skill.name, description: skill.description, category: 'general', activeVersion: skill.activeVersion,
    canManage: true, isUploaded: skill.uploaded, versions: [...skill.versions.values()].map(row => row.summary).reverse() };
}

function withoutSessionDetails({ messages: _messages, iterations: _iterations, ...row }: OptimizationSession) {
  return row;
}

function receipt(skill: StoredSkill, version: number) {
  return { name: skill.name, version, isUploaded: skill.uploaded };
}

export function createSkillOptimizationMock({ now = Date.now, readDiagnosis, additionalSkills = [] }: {
  now?: () => number;
  additionalSkills?: readonly { name: string; versions: readonly SkillFiles[] }[];
  readDiagnosis?: (context: CallContext, id: string) => Promise<{
    state: string;
    findings?: readonly {
      explanation: string;
      skill?: { name: string; version: number; digest?: string };
    }[];
  }>;
} = {}): SkillOptimizationWorkspace & {
  publishFilesForExternalVerification(context: CallContext, name: string, files: SkillFiles): Promise<SkillVersionSummary>;
} {
  const groups = new Map<string, Scope>();
  const timestamp = () => new Date(now()).toISOString();

  function scope(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let value = groups.get(key);
    if (!value) {
      if (groups.size >= 64) throw conflict('The mock workspace has reached its owner capacity.');
      value = { skills: new Map(), sessions: new Map(), candidates: new Map(), points: new Map(), operations: new Map() };
      const sample = register(value, optimizationMockSkill, fixture, true, 'uploaded');
      for (const skill of additionalSkills) {
        for (const files of skill.versions) register(value, skill.name, files, false, 'uploaded');
      }
      value.points.set(JSON.stringify([sample.skill.name, 1]), [{
        id: 'mock-optimization-point-missing-order', summary: 'Handle missing order identifiers.', severity: 'medium',
        category: 'completeness', improvementSuggestion: 'Ask for the order identifier when it is missing.',
      }]);
      groups.set(key, value);
    }
    return value;
  }

  function getSkill(state: Scope, name: string) {
    const record = state.skills.get(name);
    if (!record) throw missing();
    return record;
  }

  function versionOf(skill: StoredSkill, version: number) {
    const result = skill.versions.get(version);
    if (!result) throw missing();
    return result;
  }

  function getSession(state: Scope, id: string) {
    const result = state.sessions.get(id);
    if (!result) throw missing();
    return result;
  }

  function freshVersion(skill: StoredSkill, files: SkillFiles, activate = false, changeLog?: string) {
    const validated = skillFiles(files);
    if (skill.versions.size >= 50) throw conflict('The mock Skill has reached its version capacity.');
    const version = ++skill.latest;
    const row: StoredVersion = { files: validated, summary: { version, createdAt: timestamp(), ...(changeLog && { changeLog }) } };
    skill.versions.set(version, row);
    if (activate || skill.activeVersion === 0) {
      skill.description = described(skill.name, validated);
      skill.activeVersion = version;
    }
    return row;
  }

  function publishExternalVersion(skill: StoredSkill, files: SkillFiles, changeLog?: string) {
    const row = freshVersion(skill, files, false, changeLog);
    row.summary.externalVerification = { status: 'pending' };
    return row;
  }

  function register(state: Scope, name: string, files: SkillFiles, activate: boolean, origin: StoredSkill['origin']) {
    skillName(name);
    const existing = state.skills.get(name);
    if (existing) return { skill: existing, row: freshVersion(existing, files, activate) };
    if (state.skills.size >= 64) throw conflict('The mock workspace has reached its Skill capacity.');
    const skill: StoredSkill = { id: id('skill'), name, description: name, activeVersion: 0, latest: 0, uploaded: origin === 'uploaded', origin, versions: new Map() };
    const row = freshVersion(skill, files, activate);
    state.skills.set(name, skill);
    return { skill, row };
  }

  function update(session: StoredSession) {
    session.value.updatedAt = timestamp();
  }

  function checkSession(session: StoredSession, name: string, version: number) {
    if (session.value.skillName !== name || session.value.baseVersion !== version) {
      throw conflict('The Skill version differs from the session base.');
    }
  }

  function skillPoints(state: Scope, name: string, version: number) {
    versionOf(getSkill(state, name), version);
    return state.points.get(JSON.stringify([name, version])) ?? [];
  }

  function savedDraft(session: StoredSession, draft: SkillDraft) {
    const files = skillFiles(draft.files);
    if (session.value.iterations.length >= 64) throw conflict('The optimization session has reached its draft capacity.');
    const iteration: SkillIteration = { ...structuredClone(draft), files, draftNumber: session.value.iterations.length + 1 };
    session.value.iterations.push(iteration);
    update(session);
    return iteration;
  }

  function publication(skill: StoredSkill, row: StoredVersion): SkillPublication {
    return structuredClone({ skill: summary(skill), version: row.summary });
  }

  function getCandidate(state: Scope, name: string, id: string) {
    const entry = state.candidates.get(id);
    if (!entry || entry.skillName !== name) throw missing();
    return entry;
  }

  function replay(state: Scope, key: string, input: string) {
    const entry = state.operations.get(key);
    if (entry && entry.input !== input) throw conflict('This request key was already used for a different optimization operation.');
    if (!entry && state.operations.size >= 512) throw conflict('The mock optimization operation registry is full.');
    return entry && { id: entry.id };
  }

  function retest(state: Scope, entry: StoredCandidate) {
    if (entry.value.status === 'abandoned' || entry.value.status === 'published') throw conflict('The candidate is closed.');
    const base = versionOf(getSkill(state, entry.skillName), entry.value.baseVersion).files;
    const sourceScore = Math.min(100, Math.floor(base['SKILL.md'].trim().length / 2));
    const candidateScore = Math.min(100, Math.floor(entry.files['SKILL.md'].trim().length / 2));
    const passed = candidateScore >= sourceScore;
    const outcome: CandidateRetest = { experimentId: null, sourceScore, candidateScore, passed };
    entry.value.status = passed ? 'retest_passed' : 'retest_failed';
    entry.value.retest = outcome;
    return outcome;
  }

  return {
    async getEnterpriseSync(context) {
      return structuredClone({ enabled: true, isSyncing: false, lastResult: scope(context).enterprise });
    },
    async syncEnterprise(context) {
      const state = scope(context);
      const name = 'enterprise-mock-checklist';
      const files = { 'SKILL.md': '# Enterprise mock checklist\n\n1. Check the ticket number and confirm the required information.\n' };
      const existing = state.skills.get(name);
      const current = existing && [...existing.versions.values()].find(row => filesDigest(row.files) === filesDigest(files));
      const version = current?.summary.version ?? register(state, name, files, !existing, 'uploaded').row.summary.version;
      state.enterprise = { totalSkills: 1, successCount: 1, failedCount: 0, results: [{ skillName: name, success: true, version }] };
      return structuredClone(state.enterprise);
    },
    async proposeFromDiagnosis(context, diagnosisId, asset, key, selection) {
      const state = scope(context);
      const op = 'proposal-' + key;
      const input = JSON.stringify(selection ? [diagnosisId, asset, selection] : [diagnosisId, asset]);
      const prior = replay(state, op, input);
      if (prior) return prior;
      if (!readDiagnosis) throw skillWorkspaceError('DIAGNOSIS_UNAVAILABLE', 'unsupported-operation', 'Enable the diagnosis workspace to propose a candidate.');
      const diagnosis = await readDiagnosis(context, diagnosisId);
      if (diagnosis.state !== 'completed') throw conflict('Wait for the diagnosis to finish before creating a candidate.');
      const concurrent = replay(state, op, input);
      if (concurrent) return concurrent;
      const skill = [...state.skills.values()].find(item => item.id === asset.id);
      if (!skill) throw missing();
      const number = Number(asset.revision.replace(/^v/, ''));
      const base = versionOf(skill, number);
      if (filesDigest(base.files) !== asset.digest) throw conflict('The frozen Skill digest does not match the catalog version.');
      if (state.candidates.size >= 128) throw conflict('The mock workspace has reached its candidate capacity.');
      const findings = diagnosis.findings ?? [];
      const notes = selectedDiagnosisFindings({
        findings: findings.map(finding => finding.explanation).filter(Boolean),
        recordedFindings: findings.flatMap((finding, index) => finding.skill ? [{ ...finding, index, skill: finding.skill }] : []),
      }, { name: skill.name, version: number, digest: asset.digest }, selection);
      if (!notes.length) throw conflict('The diagnosis has no findings to apply.');
      const files = skillFiles({ ...base.files, 'SKILL.md': base.files['SKILL.md'] + '\n\n## Diagnosis recommendations\n\n' +
        notes.map(note => '- ' + note).join('\n') + '\n' });
      const candidateId = id('candidate');
      const candidate: SkillCandidate = { id: candidateId, createdAt: timestamp(), baseVersion: number, candidateVersionLabel: 'v' + number + '-candidate',
        status: 'pending_retest', summary: notes[0].slice(0, 256), hasRetestableSource: true, sourceDiagnosisId: diagnosisId,
        diff: [{ path: 'SKILL.md', before: base.files['SKILL.md'], after: files['SKILL.md'] }] };
      state.candidates.set(candidateId, { skillName: skill.name, sessionId: '', value: candidate, files });
      state.operations.set(op, { input, id: candidateId });
      return { id: candidateId };
    },
    async retestWithPlan(context, candidateId, plan, key) {
      const state = scope(context);
      const candidate = state.candidates.get(candidateId);
      if (!candidate) throw missing();
      const op = 'retest-' + key;
      const input = JSON.stringify([candidateId, plan]);
      const prior = replay(state, op, input);
      if (prior) return prior;
      retest(state, candidate);
      const runId = id('retest');
      state.operations.set(op, { input, id: runId });
      return { id: runId };
    },
    async listSkills(context, query) {
      const state = scope(context);
      const search = query.search?.toLowerCase();
      const matches = [...state.skills.values()].filter(skill =>
        (!search || (skill.name + ' ' + skill.description).toLowerCase().includes(search)) &&
        (!query.category || query.category === 'general') && (!query.source || query.source === 'all' || query.source === skill.origin));
      matches.sort((left, right) => left.name.localeCompare(right.name));
      const pageSize = query.pageSize ?? 20;
      const cursor = query.cursor ? matches.findIndex(row => row.name === query.cursor) : undefined;
      if (cursor === -1) throw invalid('cursor');
      const offset = cursor === undefined ? ((query.page ?? 1) - 1) * pageSize : cursor + 1;
      const items = matches.slice(offset, offset + pageSize).map(summary);
      return structuredClone({ items, nextCursor: offset + pageSize < matches.length ? items.at(-1)?.name : undefined,
        total: matches.length, page: Math.floor(offset / pageSize) + 1, pageSize, pages: Math.max(1, Math.ceil(matches.length / pageSize)) });
    },
    async getSkill(context, name, version) {
      const skill = getSkill(scope(context), name);
      const files = versionOf(skill, version ?? skill.activeVersion).files;
      return structuredClone({ ...summary(skill), files: Object.entries(files).map(([path, content]) => ({ path, size: Buffer.byteLength(content), executable: false })) });
    },
    async versionStatistics(context, name) {
      const skill = getSkill(scope(context), name);
      return { versions: summary(skill).versions.map(row => ({ ...row, usage: { calls7d: 0, agents: 0, successRate: null, p95Latency: null },
        trend: [], executions: [] })) };
    },
    async listLogs(context, name, version) {
      const skill = getSkill(scope(context), name);
      if (version !== undefined) versionOf(skill, version);
      return { items: [], total: 0 };
    },
    async getVersion(context, name, version, includeFiles) {
      const skill = getSkill(scope(context), name);
      const { files } = versionOf(skill, version);
      return structuredClone({ name, version, activeVersion: skill.activeVersion, content: files['SKILL.md'],
        files: Object.keys(files), ...(includeFiles && { fileContents: files }),
        skill: { id: skill.id, revision: String(version), digest: filesDigest(files) } });
    },
    async getFile(context, name, version, path) {
      const { files } = versionOf(getSkill(scope(context), name), version);
      if (!Object.hasOwn(files, path)) throw missing();
      const content = files[path];
      return { isText: true, content, size: Buffer.byteLength(content), truncated: false };
    },
    async storeSkill(context, name, files, activate, origin = 'uploaded') {
      const { skill, row } = register(scope(context), name, files, activate, origin);
      return receipt(skill, row.summary.version);
    },
    async publishFilesForExternalVerification(context, name, files) {
      return structuredClone(publishExternalVersion(getSkill(scope(context), name), files).summary);
    },
    async createVersion(context, name, content, changeLog) {
      const skill = getSkill(scope(context), name);
      const version = versionOf(skill, skill.activeVersion);
      const row = freshVersion(skill, { ...version.files, 'SKILL.md': content }, false, changeLog);
      return receipt(skill, row.summary.version);
    },
    async storeVersionedSkill(context, name, input) {
      const state = scope(context);
      const skill = state.skills.get(name);
      if (!skill) {
        if (!input.createIfMissing) throw missing();
        const { skill: created } = register(state, name, { 'SKILL.md': input.renderContent(1) }, true, 'uploaded');
        return receipt(created, 1);
      }
      for (const [version, row] of [...skill.versions].reverse()) {
        if ((input.createIfMissing || row.summary.changeLog === input.changeLog)
          && row.files['SKILL.md'] === input.renderContent(version)) return receipt(skill, version);
      }
      const { files } = versionOf(skill, skill.activeVersion);
      const row = freshVersion(skill, { ...files, 'SKILL.md': input.renderContent(skill.latest + 1) }, false, input.changeLog);
      return receipt(skill, row.summary.version);
    },
    async activateVersion(context, name, version) {
      const skill = getSkill(scope(context), name);
      const row = versionOf(skill, version);
      const verification = row.summary.externalVerification;
      if (verification && verification.status !== 'passed') {
        throw skillWorkspaceError('VERIFICATION_REQUIRED', 'conflict', 'This Skill version requires successful external verification before activation.');
      }
      skill.activeVersion = version;
      skill.description = described(skill.name, row.files);
      return receipt(skill, version);
    },
    async recordExternalVerification(context, name, version, result, note) {
      const skill = getSkill(scope(context), name);
      const { summary: versionSummary } = versionOf(skill, version);
      if (!versionSummary.externalVerification) throw conflict('This Skill version was not published for external verification.');
      if (skill.activeVersion === version && result === 'failed') {
        throw conflict('Activate another version before recording a failed result.');
      }
      const verificationNote = note?.trim();
      versionSummary.externalVerification = {
        status: result, verifiedAt: timestamp(), verifiedBy: context.principalId,
        ...(verificationNote && { note: verificationNote }),
      };
      return structuredClone(versionSummary);
    },
    async toggleSkill(context, name, enabled) {
      getSkill(scope(context), name).uploaded = enabled;
    },
    async deleteSkill(context, name) {
      const state = scope(context);
      getSkill(state, name);
      if ([...state.sessions.values()].some(session => session.value.skillName === name)) throw conflict('Close active optimization sessions first.');
      state.skills.delete(name);
      for (const key of state.points.keys()) if (JSON.parse(key)[0] === name) state.points.delete(key);
      for (const [key, candidate] of state.candidates) if (candidate.skillName === name) state.candidates.delete(key);
    },
    async deleteVersion(context, name, version) {
      const state = scope(context);
      const skill = getSkill(state, name);
      versionOf(skill, version);
      if (skill.activeVersion === version || [...state.sessions.values()].some(row => row.value.skillName === name && row.value.baseVersion === version)) {
        throw conflict('The active or in-use Skill version cannot be deleted.');
      }
      skill.versions.delete(version);
      state.points.delete(JSON.stringify([name, version]));
    },
    async downloadVersion(context, name, version) {
      return archiveSkill(versionOf(getSkill(scope(context), name), version).files);
    },
    async getFlow(context, name, version) {
      return structuredClone(versionOf(getSkill(scope(context), name), version).flow ?? { parsed: false });
    },
    async parseFlow(context, name, version) {
      const row = versionOf(getSkill(scope(context), name), version);
      const content = row.files['SKILL.md'].replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
      const items = content.split(/\r?\n/).flatMap(line => {
        const match = /^\s*(?:\d+\.|[-*])\s+(.{1,200})$/.exec(line);
        return match ? [match[1].trim()] : [];
      });
      const steps = (items.length ? items : [described(name, row.files)]).slice(0, 32).map((text, index) =>
        ({ id: 'step' + (index + 1), name: text, description: text, type: 'action' as const }));
      const nodes = steps.map(step => step.id + '["' + step.name.replace(/["<>]/g, '') + '"]');
      row.flow = { parsed: true, parsedAt: timestamp(), flow: { summary: 'Ordered instructions extracted from SKILL.md.', steps },
        mermaidCode: 'flowchart TD\n' + nodes.join(' --> ') };
      return structuredClone(row.flow);
    },
    async listSessions(context, name, version) {
      const state = scope(context);
      versionOf(getSkill(state, name), version);
      return structuredClone([...state.sessions.values()].filter(row => row.value.skillName === name && row.value.baseVersion === version)
        .map(row => withoutSessionDetails(row.value)).reverse());
    },
    async openSession(context, name, version, key) {
      const state = scope(context);
      versionOf(getSkill(state, name), version);
      const operation = key === undefined ? undefined : 'open-session:' + optimizationSessionKey(key);
      const fingerprint = JSON.stringify([name,version]);
      const replay = operation && state.operations.get(operation);
      if (replay) {
        if (replay.input !== fingerprint) throw conflict('This request key was used for a different optimization session.');
        return structuredClone(getSession(state,replay.id).value);
      }
      if (state.sessions.size >= 64) throw conflict('The mock workspace has reached its session capacity.');
      const value: OptimizationSession = { id: id('session'), title: name + ' v' + version, skillName: name, baseVersion: version,
        updatedAt: timestamp(), messages: [], iterations: [] };
      state.sessions.set(value.id, { value, applied: new Map() });
      if (operation) state.operations.set(operation,{input:fingerprint,id:value.id});
      return structuredClone(value);
    },
    async getSession(context, id) {
      return structuredClone(getSession(scope(context), id).value);
    },
    async renameSession(context, id, title) {
      const session = getSession(scope(context), id);
      session.value.title = title;
      update(session);
      return structuredClone(session.value);
    },
    async closeSession(context, id) {
      const state = scope(context);
      if (!state.sessions.delete(id)) throw missing();
      for (const [key, candidate] of state.candidates) {
        if (candidate.sessionId === id && !candidate.publication) state.candidates.delete(key);
      }
    },
    async getPlan(context, id) {
      return structuredClone(getSession(scope(context), id).plan ?? null);
    },
    async createPlan(context, idValue, name, version) {
      const state = scope(context);
      const session = getSession(state, idValue);
      checkSession(session, name, version);
      if (!session.plan) {
        const points = skillPoints(state, name, version).filter(point => !point.resolvedAt);
        const titles = points.length ? points.map(point => point.summary) : ['Review the expected inputs and outputs.'];
        session.plan = { id: id('plan'), status: 'draft', items: titles.map((title, rank) => ({
          id: id('item'), rank: rank + 1, title, route: 'core', status: 'pending', targetFile: 'SKILL.md',
        })) };
        update(session);
      }
      return structuredClone(session.plan);
    },
    async editPlanItem(context, itemId, change) {
      const state = scope(context);
      for (const session of state.sessions.values()) {
        const item = session.plan?.items.find(value => value.id === itemId);
        if (!item) continue;
        if (item.status === 'applied' || session.plan?.status === 'applied') throw conflict('The plan has already been applied.');
        if (change.route !== undefined) {
          item.route = change.route;
          item.targetFile = change.route === 'core' ? 'SKILL.md' : change.route === 'reference' ? 'references/optimization.md' : null;
        }
        if (change.status !== undefined) item.status = change.status;
        if (change.conflictResolution !== undefined) item.rationale = change.conflictResolution;
        update(session);
        return structuredClone(item);
      }
      throw missing();
    },
    async chat(context, input) {
      const state = scope(context);
      const session = getSession(state, input.threadId);
      checkSession(session, input.skillName, input.baseVersion);
      if (input.planId && input.planId !== session.plan?.id) throw missing();
      if (session.value.messages.length >= 128) throw conflict('The optimization session has reached its message capacity.');
      const { files } = versionOf(getSkill(state, input.skillName), input.baseVersion);
      const text = 'Mock optimization draft generated from your feedback.';
      const applicable = session.plan?.items.filter(item => item.status === 'pending' && item.targetFile !== null && item.targetFile !== undefined) ?? [];
      const updates = new Map<string, string[]>();
      for (const item of applicable) {
        const target = item.targetFile!;
        updates.set(target, [...updates.get(target) ?? [], item.title, ...(item.rationale ? [item.rationale] : [])]);
      }
      const updatedFiles = { ...files };
      if (input.userFeedback) updatedFiles['SKILL.md'] += '\n\n## Optimization notes\n\n' + input.userFeedback + '\n';
      for (const [path, notes] of updates) updatedFiles[path] = (updatedFiles[path] ?? '') + '\n\n' + notes.map(note => '- ' + note).join('\n') + '\n';
      const instruction = input.userFeedback || 'Execute the optimization plan.';
      const draft: SkillDraft = { summary: instruction.slice(0, 256), files: updatedFiles, appliedPlanItemIds: applicable.map(item => item.id) };
      skillFiles(draft.files);
      session.value.messages.push({ id: id('message'), role: 'user', content: instruction }, { id: id('message'), role: 'agent', content: text });
      update(session);
      return { text, draft };
    },
    async saveIteration(context, id, draft) {
      const session = getSession(scope(context), id);
      if (draft.appliedPlanItemIds?.some(item => !session.plan?.items.some(row => row.id === item && row.status === 'pending'))) {
        throw invalid('appliedPlanItemIds');
      }
      return structuredClone(savedDraft(session, draft));
    },
    async applyIteration(context, id, draftNumber) {
      const state = scope(context);
      const session = getSession(state, id);
      const previous = session.applied.get(draftNumber);
      if (previous) return structuredClone(previous);
      const draft = session.value.iterations.find(row => row.draftNumber === draftNumber);
      if (!draft) throw missing();
      const skill = getSkill(state, session.value.skillName);
      const row = freshVersion(skill, draft.files, false, draft.summary);
      const result = publication(skill, row);
      session.applied.set(draftNumber, result);
      if (session.plan && draft.appliedPlanItemIds?.length) {
        for (const item of session.plan.items) if (draft.appliedPlanItemIds.includes(item.id)) item.status = 'applied';
        session.plan.status = 'applied';
      }
      update(session);
      return structuredClone(result);
    },
    async listPoints(context, name, version, includeResolved) {
      return structuredClone(skillPoints(scope(context), name, version).filter(point => includeResolved || !point.resolvedAt));
    },
    async resolvePoints(context, name, id, pointIds) {
      const state = scope(context);
      const session = getSession(state, id);
      checkSession(session, name, session.value.baseVersion);
      const points = skillPoints(state, name, session.value.baseVersion);
      if (pointIds.some(pointId => !points.some(point => point.id === pointId))) throw missing();
      let count = 0;
      for (const point of points) if (pointIds.includes(point.id) && !point.resolvedAt) {
        point.resolvedAt = timestamp();
        count++;
      }
      return count;
    },
    async downloadDraft(context, name, version, sessionId, draftNumber) {
      const session = getSession(scope(context), sessionId);
      checkSession(session, name, version);
      const draft = session.value.iterations.find(row => row.draftNumber === draftNumber);
      if (!draft || session.value.diagnosisSource) throw missing();
      return archiveSkill(draft.files);
    },
    async downloadCandidate(context, name, version, id) {
      const state = scope(context);
      versionOf(getSkill(state, name), version);
      const entry = getCandidate(state, name, id);
      if (entry.value.baseVersion !== version || ['abandoned', 'published'].includes(entry.value.status)) throw missing();
      return archiveSkill(entry.files);
    },
    async listCandidates(context, name, version, sessionId, diagnosisId) {
      const state = scope(context);
      versionOf(getSkill(state, name), version);
      if (sessionId !== undefined) checkSession(getSession(state, sessionId), name, version);
      return structuredClone([...state.candidates.values()].filter(row => row.skillName === name && row.value.baseVersion === version &&
        (!sessionId || row.sessionId === sessionId) && (!diagnosisId || row.value.sourceDiagnosisId === diagnosisId)).map(row => row.value));
    },
    async createCandidate(context, name, input) {
      const state = scope(context);
      const session = getSession(state, input.sessionId);
      checkSession(session, name, input.baseVersion);
      if (state.candidates.size >= 128) throw conflict('The mock workspace has reached its candidate capacity.');
      const base = versionOf(getSkill(state, name), input.baseVersion).files;
      const files = skillFiles(input.candidateFiles);
      const paths = new Set([...Object.keys(base), ...Object.keys(files)]);
      const diff = [...paths].filter(path => base[path] !== files[path]).map(path => ({ path, before: base[path], after: files[path] }));
      if (!diff.length) throw conflict('The candidate does not differ from the base Skill.');
      const entry: SkillCandidate = { id: id('candidate'), createdAt: timestamp(), baseVersion: input.baseVersion, status: 'pending_retest',
        summary: input.summary, candidateVersionLabel: 'v' + input.baseVersion + '-candidate', hasRetestableSource: true,
        ...(input.sourceExperimentId && { sourceExperimentId: input.sourceExperimentId }), diff };
      state.candidates.set(entry.id, { skillName: name, sessionId: session.value.id, value: entry, files });
      return structuredClone(entry);
    },
    async retestCandidate(context, name, id) {
      const state = scope(context);
      const entry = getCandidate(state, name, id);
      if (entry.value.status === 'abandoned' || entry.value.status === 'published') throw conflict('The candidate is closed.');
      return structuredClone(entry.value.retest ?? retest(state, entry));
    },
    async publishCandidate(context, name, id) {
      const state = scope(context);
      const entry = getCandidate(state, name, id);
      if (entry.publication) return structuredClone(entry.publication);
      if (entry.value.status !== 'retest_passed') throw conflict('Candidate retest must pass before publication.');
      const skill = getSkill(state, name);
      const row = publishExternalVersion(skill, entry.files, entry.value.summary);
      entry.value.status = 'published';
      entry.value.publishedVersion = row.summary.version;
      entry.publication = publication(skill, row);
      return structuredClone(entry.publication);
    },
    async abandonCandidate(context, name, id) {
      const entry = getCandidate(scope(context), name, id);
      if (entry.value.status === 'published') throw conflict('A published candidate cannot be abandoned.');
      entry.value.status = 'abandoned';
      return structuredClone(entry.value);
    },
  };
}
