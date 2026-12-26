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
      const linked: string[] = [];
      const bundle = trace as { team?: import('../../../packages/core/observation/interfaces/observation-relationships-service').TeamTraceProjection };
      for (const result of snapshot.results) {
        if (result.evaluator !== 'preset-team-checks' || !Array.isArray(result.evidence?.points)) continue;
        for (const point of result.evidence.points) {
          const proof = point?.evidence?.json;
          if (!proof?.rootTraceId || !proof.spanId) continue;
          const team = bundle.team;
          if (proof.traceId === snapshot.traceId) {
            if (proof.traceRevision !== snapshot.traceRevision || proof.teamRevision !== team?.revision ||
                !trace.spans.some(s => s.spanId === proof.spanId && s.attributes['openjiuwen.execution.subject.id'] === proof.subjectId)) {
              throw new Error('Local member check does not resolve in its frozen evidence');
            }
            continue;
          }
          const member = team?.members.find(m => m.traceId === proof.traceId && m.revision === proof.traceRevision);
          const event = member?.spans.find(s => s.spanId === proof.spanId);
          if (!event || team?.traceRevision !== snapshot.traceRevision || team?.revision !== proof.teamRevision ||
              proof.rootTraceId !== snapshot.traceId || event.attributes['openjiuwen.execution.subject.id'] !== proof.subjectId) {
            throw new Error('Member check does not resolve in its frozen evidence');
          }
          linked.push(event.traceId + ' · ' + event.spanId);
        }
      }
      await host.publish({ ...stage, state: 'completed' });
      return {
        summary: 'Reviewed saved case evidence',
        findings: [
          ...linked.map(explanation => ({ code: 'LINKED_MEMBER_EVENT', explanation, evidence: input.evidence })),
          { code: 'TRACE_SPAN_COUNTS', explanation: String(trace.spans.length), evidence: input.evidence },
          { code: 'CASE_DIAGNOSIS_RECORDED_SCORE', explanation: String(snapshot.results[0].score), evidence: input.evidence },
        ],
        report: { ...report, sections: [{ type: 'markdown', title: 'Input', content: snapshot.input }] },
      };
    },
  };
}
