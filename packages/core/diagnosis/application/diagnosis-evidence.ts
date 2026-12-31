import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactStore } from '../../foundation/storage';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../observation/interfaces/observation-browser-service';
import type { DiagnosisEvidence } from '../interfaces/diagnosis-service';
import type { DiagnosisPluginSubmission } from '../interfaces/diagnosis-plugin-service';
import type { DiagnosisEvidenceAccess, DiagnosisEvidenceReader } from '../interfaces/diagnosis-evidence-service';
import { diagnosisError } from '../validation/diagnosis-input';
export function createDiagnosisEvidenceAccess(observation: Pick<ObservationService,'getTraceDetail'|'freeze'|'getFrozenSnapshot'>,
  projection: ObservationExecutionProjection, artifacts: ArtifactStore, additionalReaders: readonly DiagnosisEvidenceReader[] = []): DiagnosisEvidenceAccess {
  async function readTrace(context: WorkspaceContext, source: DiagnosisEvidence) {
    if (!source.traceId) throw diagnosisError('DIAGNOSIS_EVIDENCE_INVALID','invalid-content','Trace evidence requires a Trace ID.');
    const snapshot = await observation.getFrozenSnapshot(context, source.traceId, source.artifact);
    if (snapshot.artifact.sizeBytes > 64*1024**2) throw diagnosisError('DIAGNOSIS_EVIDENCE_TOO_LARGE','payload-too-large','The diagnosis evidence exceeds its read limit.');
    let count=0;const parts:Uint8Array[]=[];
    for await (const part of await artifacts.read(context,snapshot.artifact)) { count+=part.length;if(count>snapshot.artifact.sizeBytes)throw diagnosisError('DIAGNOSIS_EVIDENCE_UNAVAILABLE','unavailable','The evidence size changed.');parts.push(part); }
    if(count!==snapshot.artifact.sizeBytes)throw diagnosisError('DIAGNOSIS_EVIDENCE_UNAVAILABLE','unavailable','The evidence is incomplete.');
    try {
      const bundle=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,count)));
      if(bundle?.format!=='agent-insight.trace-bundle'||bundle.version!==2||bundle.traceId!==source.traceId||!Array.isArray(bundle.spans)||!bundle.spans.length||bundle.spans.some((span:{traceId?:string;spanId?:string;attributes?:unknown})=>!span||span.traceId!==source.traceId||!span.spanId||!span.attributes))throw new Error('Invalid trace bundle');
      return bundle as unknown;
    } catch {
      throw diagnosisError('DIAGNOSIS_EVIDENCE_INVALID','invalid-content','The frozen evidence is not a valid Trace snapshot.');
    }
  }
  const readers = new Map<string, DiagnosisEvidenceReader>();
  const readerKey = (kind: string, schema: { type: string; version: string }) => JSON.stringify([kind, schema.type, schema.version]);
  for (const reader of [{ kind: 'trace', schema: { type: 'agent-insight.trace-bundle', version: '2' }, read: readTrace }, ...additionalReaders]) {
    const key = readerKey(reader.kind, reader.schema);
    if (readers.has(key)) throw new Error('Duplicate diagnosis evidence reader registration.');
    readers.set(key, reader);
  }
  async function read(context: WorkspaceContext, source: DiagnosisEvidence) {
    const kind = source.kind ?? (source.traceId ? 'trace' : 'artifact');
    const schema = source.schema ?? (kind === 'trace' ? { type: 'agent-insight.trace-bundle', version: '2' } : undefined);
    const reader = schema && readers.get(readerKey(kind, schema));
    if (!reader) throw diagnosisError('DIAGNOSIS_EVIDENCE_KIND_UNAVAILABLE','unsupported-operation','No authorized reader supports this evidence kind and schema version.');
    context.signal?.throwIfAborted();
    return reader.read(context, source);
  }
  return { read, async prepare(context:WorkspaceContext,input:DiagnosisPluginSubmission,key:string) {
    let evidence=input.evidence;
    if(!evidence.length&&input.executionId){
      const identity=projection.identify(input.executionId);
      if(!identity)throw diagnosisError('DIAGNOSIS_EXECUTION_NOT_FOUND','not-found','The selected execution was not found.');
      const trace=await observation.getTraceDetail(context,identity.traceId);
      if(trace.indexing)throw diagnosisError('DIAGNOSIS_TRACE_INDEXING','conflict','Wait for the Trace to finish indexing.');
      const frozen=await observation.freeze(context,trace.traceId,{revision:trace.revision,...(!identity.spanId && trace.spans.some(s => s.spanId === trace.rootSpanId &&
        s.attributes['openjiuwen.execution.subject.kind'] === 'team_leader') && { includeTeam: true }), ...(identity.spanId&&{executionSpanId:identity.spanId})},key);
      evidence=[{kind:'trace',schema:{type:'agent-insight.trace-bundle',version:'2'},role:'primary',traceId:frozen.traceId,artifact:{id:frozen.artifact.id,revision:frozen.artifact.revision,digest:frozen.artifact.digest}}];
    }
    for(const source of evidence)await read(context,source);
    return {...input,evidence};
  }};
}
