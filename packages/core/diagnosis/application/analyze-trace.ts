import type { CaseDiagnosisTarget } from '../interfaces/case-diagnosis-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../foundation/storage';
import type { ObservationService, ObservationSpan } from '../../observation/interfaces/trace-service';
import type { DiagnosisEvidence, DiagnosisModule, DiagnosisRun, DiagnosisSkillBaseline } from '../interfaces/diagnosis-service';
import { diagnosisError } from '../validation/diagnosis-input';

type Finding = NonNullable<DiagnosisRun['findings']>[number];
const maxTraceBytes = 32 * 1024 ** 2;
const maxDiagnosisBytes = 64 * 1024 ** 2;
export const traceDiagnosticsAnalyzer = { key: 'trace-integrity', version: '1' } as const;
export type ReportDiagnosisProgress = (module: DiagnosisModule, state: 'running' | 'completed') => Promise<void>;
export type ReadDiagnosisSkillDigest = (context: WorkspaceContext, name: string, version: number) => Promise<string | undefined>;

function recordedSkill(span: ObservationSpan): DiagnosisSkillBaseline | undefined {
  const attrs = span.attributes;
  const name = attrs['skill.name'] ?? attrs.skillName ?? attrs.skill;
  const rawVersion = attrs['skill.version'] ?? attrs.skillVersion;
  const version = typeof rawVersion === 'number' ? rawVersion : typeof rawVersion === 'string' && /^v?\d+$/.test(rawVersion)
    ? Number(rawVersion.replace(/^v/, '')) : 0;
  if (typeof name !== 'string' || !name.trim() || name.length > 200 || !Number.isSafeInteger(version) || version <= 0) return;
  const rawDigest = attrs['skill.digest'] ?? attrs['agent_insight.skill.digest'];
  const digest = typeof rawDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(rawDigest) ? rawDigest : undefined;
  return { name, version, digest };
}

export function collectDiagnosisSkills(spans: readonly ObservationSpan[]): DiagnosisSkillBaseline[] {
  const skills = new Map<string, DiagnosisSkillBaseline>();
  for (const span of spans) {
    const skill = recordedSkill(span);
    if (skill) skills.set(JSON.stringify(skill), skill);
  }
  return [...skills.values()];
}

export async function resolveDiagnosisSkill(context: WorkspaceContext, skill: DiagnosisSkillBaseline, read?: ReadDiagnosisSkillDigest) {
  if (skill.digest || !read) return skill;
  const digest = await read(context, skill.name, skill.version);
  return digest ? { ...skill, digest } : skill;
}

function outline(spans: readonly ObservationSpan[], source: DiagnosisEvidence): Finding[] {
  const ids = new Set(spans.map(span => span.spanId));
  let failures = 0, unfinished = 0, roots = 0, missingParents = 0;
  const skillFailures = new Map<string, { skill: DiagnosisSkillBaseline; count: number }>();
  for (const span of spans) {
    const status = span.attributes['otel.status_code'];
    const execution = span.attributes.executionStatus ?? span.attributes.execution_status;
    const reported = span.attributes.traceStatus ?? span.attributes.trace_status;
    if (status === 'ERROR' || execution === 'failed' || execution === 'interrupted' ||
        reported === 'failed' || reported === 'timed_out' || reported === 'interrupted') {
      failures++;
      if (span.attributes.kind === 'skill' || span.attributes['gen_ai.operation.name'] === 'execute_skill') {
        const skill = recordedSkill(span);
        if (skill) {
          const key = JSON.stringify(skill);
          const previous = skillFailures.get(key);
          skillFailures.set(key, { skill, count: (previous?.count ?? 0) + 1 });
        }
      }
    }
    if (span.endTimeUnixNano === undefined) unfinished++;
    if (span.parentSpanId === undefined) roots++;
    else if (!ids.has(span.parentSpanId)) missingParents++;
  }
  const findings: Finding[] = [];
  const add = (code: string, explanation: string) => findings.push({ code, explanation, evidence: [source] });
  add('TRACE_SPAN_COUNTS', `Snapshot contains ${spans.length} spans and ${roots} root spans.`);
  if (failures) add('TRACE_RECORDED_FAILURES', `${failures} spans report failure, interruption, or timeout.`);
  if (unfinished) add('TRACE_UNFINISHED_SPANS', `${unfinished} spans have no recorded end time.`);
  if (missingParents) add('TRACE_MISSING_PARENT_SPANS', `${missingParents} spans refer to a parent absent from the snapshot.`);
  for (const { skill, count } of skillFailures.values()) {
    findings.push({ code: 'TRACE_SKILL_EXECUTION_FAILURES', skill, evidence: [source],
      explanation: `${count} recorded Skill execution spans failed for ${skill.name} v${skill.version}. Review handling of the failed Skill execution.` });
  }
  return findings;
}

export function createTraceDiagnostics(observation: Pick<ObservationService, 'getFrozenSnapshot'>, artifacts: ArtifactStore,
  readSkillDigest?: ReadDiagnosisSkillDigest) {
  async function read(context: WorkspaceContext, traceId: string, artifact: ArtifactRef): Promise<readonly ObservationSpan[]> {
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of await artifacts.read(context, artifact)) {
        size += chunk.length;
        if (size > artifact.sizeBytes) throw new Error('Trace snapshot size changed');
        chunks.push(chunk);
      }
      const bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
      if (bundle.format !== 'agent-insight.trace-bundle' || bundle.version !== 2 || bundle.traceId !== traceId ||
          size !== artifact.sizeBytes || !Array.isArray(bundle.spans) || !bundle.spans.length ||
          bundle.spans.some((span: ObservationSpan) => span.traceId !== traceId || !span.spanId || !span.attributes)) {
        throw new Error('The snapshot is not a valid Trace bundle');
      }
      return bundle.spans;
    } catch (cause) {
      if (context.signal?.aborted) throw cause;
      throw diagnosisError('DIAGNOSIS_EVIDENCE_UNAVAILABLE', 'unavailable', '无法读取固定的 Trace 快照。');
    }
  }
  return async (context: WorkspaceContext, evidence: readonly DiagnosisEvidence[], caseFindings: readonly Finding[] = [],
    caseSnapshot?: CaseDiagnosisTarget, progress?: ReportDiagnosisProgress) => {
    const findings: Finding[] = [...caseFindings];
    const skills = new Map<string, DiagnosisSkillBaseline>();
    let totalBytes = 0;
    if (evidence.length) await progress?.('trace', 'running');
    for (const source of evidence) {
      if (!source.traceId) {
        throw diagnosisError('DIAGNOSIS_TRACE_EVIDENCE_REQUIRED', 'invalid-input', '请先从观测记录生成 Trace 快照。');
      }
      const { artifact } = await observation.getFrozenSnapshot(context, source.traceId, source.artifact);
      totalBytes += artifact.sizeBytes;
      if (artifact.sizeBytes > maxTraceBytes || totalBytes > maxDiagnosisBytes) {
        throw diagnosisError('DIAGNOSIS_EVIDENCE_TOO_LARGE', 'payload-too-large', 'Trace 快照超过单次诊断读取限制。');
      }
      const spans = await read(context, source.traceId, artifact);
      findings.push(...outline(spans, source));
      for (const skill of collectDiagnosisSkills(spans)) skills.set(JSON.stringify(skill), skill);
    }
    if (readSkillDigest) {
      const unresolved = [...skills].filter(([, skill]) => !skill.digest).slice(0, 32);
      for (const [key, skill] of unresolved) {
        const digests = [...skills.values()].filter(row => row.name === skill.name && row.version === skill.version && row.digest);
        if (digests.length > 1) continue;
        skills.set(key, digests[0] ?? await resolveDiagnosisSkill(context, skill, readSkillDigest));
      }
      for (const [index, finding] of findings.entries()) {
        if (finding.skill) findings[index] = { ...finding, skill: skills.get(JSON.stringify(finding.skill)) ?? finding.skill };
      }
    }
    if (evidence.length) await progress?.('trace', 'completed');
    if (caseSnapshot?.artifacts?.length) {
      await progress?.('benchmark', 'running');
      findings.push({ code: 'CASE_DIAGNOSIS_BENCHMARK_ARTIFACTS',
        explanation: `Recorded Benchmark artifacts: ${caseSnapshot.artifacts.map(artifact => artifact.name + ' (' + artifact.digest + ')').join(', ')}.`,
        evidence });
      await progress?.('benchmark', 'completed');
    }
    async function* content() {
      yield Buffer.from(JSON.stringify({ format: 'agent-insight.diagnosis-report', version: 1,
        analyzer: traceDiagnosticsAnalyzer, evidence, findings, ...(caseSnapshot && { caseSnapshot }) }));
    }
    await progress?.('report', 'running');
    const report = await artifacts.put(context, content());
    await progress?.('report', 'completed');
    return { findings, report, skills: [...new Map([...skills.values()].map(skill => [JSON.stringify(skill), skill])).values()] };
  };
}
