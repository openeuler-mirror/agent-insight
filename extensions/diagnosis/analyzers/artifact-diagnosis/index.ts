import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AgentTaskRuntime } from '../../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime';
import { triggerDescriptionFile, type ArtifactDiagnosisBundle } from '../../../../packages/core/diagnosis/interfaces/artifact-diagnosis';
import { readCaseDiagnosisContext } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisOptions, DiagnosisPlugin, DiagnosisPluginDescriptor, DiagnosisPluginResult } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import { diagnosisError } from '../../../../packages/core/diagnosis/validation/diagnosis-input';
import { loadDiagnosisSkill } from '../../skills';
interface Finding { title: string; analysis: string; references: { artifactId: string; quote: string }[]; suggestions: string[] }
interface Report { summary: string; findings: Finding[]; limitations: string[] }
const invalid = () => diagnosisError('DIAGNOSIS_ARTIFACT_REPORT_INVALID', 'invalid-content', 'Submit a bounded artifact report with exact quotations from the authorized evidence.');
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && !!value.trim() && value.length <= maximum;
function validate(value: Readonly<Record<string, unknown>>, bundle: ArtifactDiagnosisBundle): Report {
  if (Buffer.byteLength(JSON.stringify(value)) > 64 * 1024 || !text(value.summary, 1200) ||
      !Array.isArray(value.findings) || value.findings.length > 12 || !Array.isArray(value.limitations) ||
      !value.limitations.length || value.limitations.length > 8 || value.limitations.some(item => !text(item, 1000))) throw invalid();
  for (const finding of value.findings) {
    if (!finding || !text(finding.title, 200) || !text(finding.analysis, 4000) || !Array.isArray(finding.references) ||
        !finding.references.length || finding.references.length > 4 || !Array.isArray(finding.suggestions) ||
        finding.suggestions.length > 6 || finding.suggestions.some((item: unknown) => !text(item, 500))) throw invalid();
    for (const ref of finding.references) {
      const file = bundle.files.find(file => file.id === ref?.artifactId);
      if (!file || !text(ref.quote, 2400) || !file.content.includes(ref.quote)) throw invalid();
    }
  }
  return JSON.parse(JSON.stringify(value)) as Report;
}
export function createArtifactDiagnosisPlugin({ runtime }: { runtime: AgentTaskRuntime }): DiagnosisPlugin {
  const skill = loadDiagnosisSkill('artifact-diagnosis');
  const descriptor: DiagnosisPluginDescriptor = { protocolVersion: 1, ref: { key: 'artifact-diagnosis', version: '1' },
    digest: createHash('sha256').update(skill.content).update(readFileSync(__filename)).digest('hex'),
    title: { zh: '产物诊断', en: 'Artifact diagnosis' }, requiredEvidence: ['artifacts'], requiresModel: true,
    optionsSchema: { type: 'object', additionalProperties: false }, report: { type: 'artifact-diagnosis-report', version: '1', renderer: 'generic' } };
  return { descriptor, async analyze(context, input, host) {
    const sources = input.evidence.filter(source => source.kind === 'artifacts');
    const traceAvailable = input.evidence.some(source => (source.kind ?? (source.traceId ? 'trace' : 'artifact')) === 'trace');
    if (sources.length !== 1) throw diagnosisError('DIAGNOSIS_EVIDENCE_REQUIRED', 'invalid-content', 'Select one fixed artifact evidence bundle.');
    await host.publish({ type: 'stage', stageId: 'evidence', title: 'Artifact evidence', state: 'running' });
    const bundle = await host.readEvidence(sources[0]) as ArtifactDiagnosisBundle;
    const evaluation = readCaseDiagnosisContext(input);
    const routing = !traceAvailable && evaluation?.trigger && !evaluation.traceId && evaluation.input === bundle.task.input &&
      (evaluation.actualOutput === 'trigger' || evaluation.actualOutput === 'skip') &&
      (evaluation.referenceOutput === 'trigger' || evaluation.referenceOutput === 'skip') &&
      evaluation.actualOutput === bundle.task.actualOutput && evaluation.referenceOutput === bundle.task.referenceOutput &&
      bundle.files.some(file => file.id === triggerDescriptionFile && !file.truncated && file.content === evaluation.trigger?.description);
    const triggerSkill = routing && evaluation.actualOutput !== evaluation.referenceOutput &&
      evaluation.results.some(result => result.evaluator === 'preset-skill-trigger' && result.score === 0 &&
        bundle.task.results.some(row => row.id === result.id && row.evaluator === result.evaluator && row.score === result.score))
      ? evaluation.skill : undefined;
    const inventory = bundle.files.map(({ content: _content, ...file }) => file);
    await host.publish({ type: 'artifact', stageId: 'evidence', key: 'source', visibility: 'progress', content: JSON.parse(JSON.stringify({ task: bundle.task, files: inventory, omitted: bundle.omitted })) });
    await host.publish({ type: 'stage', stageId: 'evidence', title: 'Artifact evidence', state: 'completed' });
    await host.publish({ type: 'stage', stageId: 'analysis', title: 'Artifact analysis', state: 'running' });
    let report: Report | undefined;
    await runtime.run(context, { agentKey: runtime.key, model: input.modelKey, systemAgent: 'artifact-diagnosis', system: skill.content,
      prompt: 'Diagnose the fixed artifacts using read_context and read_artifact. Submit the evidence-backed result with submit_report. Execution Trace will not be analyzed by this strategy.' +
        (routing ? ' Only assess the Skill trigger decision (trigger or skip). Cite exact wording from the routing description and recommend wording changes only when supported by the evidence. The Skill workflow was not executed.' : ''), timeoutMs: 180_000,
      onEvent: async event => { await host.publish({ type: 'activity', stageId: 'analysis', message: event.name + ' · ' + event.status + (event.code ? ' · ' + event.code : '') }); },
      tools: [
        { name: 'read_context', description: 'Read the authorized task, selected assessments, artifact inventory, omitted files and evidence limits.', readOnly: true,
          inputSchema: { type: 'object', properties: {}, additionalProperties: false }, async invoke() {
            return { output: { task: bundle.task, files: inventory, omitted: bundle.omitted, executionTraceAvailable: traceAvailable, executionTraceAnalyzed: false } };
          } },
        { name: 'read_artifact', description: 'Read a bounded excerpt of an authorized frozen artifact. Use exact content for report quotations.', readOnly: true,
          inputSchema: { type: 'object', properties: { artifactId: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 16000 } }, required: ['artifactId'], additionalProperties: false },
          async invoke(_context, args) {
            const file = bundle.files.find(file => file.id === args.artifactId);
            const offset = args.offset ?? 0, limit = args.limit ?? 16000;
            if (!file || !Number.isSafeInteger(offset) || Number(offset) < 0 || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 16000) throw invalid();
            return { output: { ...file, content: file.content.slice(Number(offset), Number(offset) + Number(limit)), offset, pageTruncated: Number(offset) + Number(limit) < file.content.length, excerptCharacters: file.content.length } };
          } },
        { name: 'submit_report', description: 'Validate and submit the final artifact diagnosis. Every finding requires exact file quotations. Limitations are required.',
          inputSchema: { type: 'object', properties: { summary: { type: 'string', maxLength: 1200 }, findings: { type: 'array', maxItems: 12, items: { type: 'object', properties: {
            title: { type: 'string' }, analysis: { type: 'string' }, references: { type: 'array', items: { type: 'object', properties: { artifactId: { type: 'string' }, quote: { type: 'string' } }, required: ['artifactId', 'quote'], additionalProperties: false } },
            suggestions: { type: 'array', items: { type: 'string' } } }, required: ['title', 'analysis', 'references', 'suggestions'], additionalProperties: false } }, limitations: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } } }, required: ['summary', 'findings', 'limitations'], additionalProperties: false },
          async invoke(_context, args) { report = validate(args, bundle); return { output: 'Artifact report verified.', completed: true }; } },
      ] });
    if (!report) throw invalid();
    const result: Report = report;
    const findings = result.findings.map((finding, index) => ({ code: 'ARTIFACT_FINDING_' + (index + 1),
      ...(triggerSkill && finding.references.some(ref => ref.artifactId === triggerDescriptionFile) && { skill: triggerSkill }),
      ...(finding.suggestions.length && { correctionGuidance: finding.suggestions.join('\n') }),
      explanation: [finding.title, finding.analysis, ...finding.references.map(ref => {
        const file = bundle.files.find(file => file.id === ref.artifactId)!;
        return file.name + ' · ' + file.digest + '\n' + ref.quote;
      }), ...finding.suggestions].join('\n'), evidence: sources }));
    const sections: DiagnosisPluginResult['report']['sections'] = [
      { type: 'markdown', title: 'Evidence limits', content: traceAvailable ? 'Execution Trace is not analyzed by this artifact strategy.' : 'No execution Trace is available. Findings are limited to the recorded artifact content and assessments.' },
      { type: 'table', title: 'Artifact inventory', columns: ['File', 'Digest', 'Excerpt truncated'], rows: inventory.map(file => [file.name, file.digest, String(file.truncated)]) },
      { type: 'table', title: 'Artifact quotations', columns: ['File', 'Digest', 'Quote'], rows: result.findings.flatMap(finding => finding.references.map(ref => {
        const file = bundle.files.find(file => file.id === ref.artifactId)!; return [file.name, file.digest, ref.quote];
      })) },
      { type: 'markdown', title: 'Evidence limits', content: result.limitations.join('\n') },
    ];
    if (bundle.omitted.length) sections.push({ type: 'table', title: 'Omitted artifacts', columns: ['File', 'Reason'], rows: bundle.omitted.map(file => [file.name, file.reason]) });
    await host.publish({ type: 'artifact', stageId: 'analysis', key: 'report', visibility: 'final', content: JSON.parse(JSON.stringify(result)) as DiagnosisOptions });
    await host.publish({ type: 'stage', stageId: 'analysis', title: 'Artifact analysis', state: 'completed' });
    return { summary: result.summary, findings, ...(triggerSkill && { skills: [triggerSkill] }),
      report: { ...descriptor.report, sections, payload: { executionTraceAvailable: traceAvailable, executionTraceAnalyzed: false } } };
  } };
}
