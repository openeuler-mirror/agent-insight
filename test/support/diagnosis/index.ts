import { readCaseDiagnosisContext } from '../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisPlugin } from '../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';

export function createCaseEvidenceAnalyzer(): DiagnosisPlugin {
  const report = { type: 'case-evidence', version: '1', renderer: 'generic' };
  return {
    descriptor: {
      protocolVersion: 1, ref: { key: 'case-evidence', version: '1' }, digest: 'c'.repeat(64),
      title: { zh: '用例证据', en: 'Case evidence' }, requiredEvidence: ['trace'], requiresModel: false,
      optionsSchema: { type: 'object', properties: {}, additionalProperties: false }, report,
    },
    async analyze(_context, input, host) {
      const stage = { type: 'stage', stageId: 'inspect', title: 'Inspect case evidence' } as const;
      await host.publish({ ...stage, state: 'running' });
      const snapshot = readCaseDiagnosisContext(input);
      const trace = await host.readEvidence(input.evidence[0]);
      if (!snapshot?.results.length || !trace || typeof trace !== 'object' || !('traceId' in trace) ||
          trace.traceId !== snapshot.traceId || !('spans' in trace) || !Array.isArray(trace.spans) || !trace.spans.length) {
        throw new Error('Expected the recorded score and its frozen Trace spans');
      }
      await host.publish({ ...stage, state: 'completed' });
      return {
        summary: 'Reviewed saved case evidence',
        findings: [
          { code: 'TRACE_SPAN_COUNTS', explanation: String(trace.spans.length), evidence: input.evidence },
          { code: 'CASE_DIAGNOSIS_RECORDED_SCORE', explanation: String(snapshot.results[0].score), evidence: input.evidence },
        ],
        report: { ...report, sections: [{ type: 'markdown', title: 'Input', content: snapshot.input }] },
      };
    },
  };
}
