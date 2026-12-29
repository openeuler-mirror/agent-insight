import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { Logger } from '../../foundation/common/logging/logger';
import type { ArtifactStore } from '../../foundation/storage';
import type { TraceDiagnosisRecords, StoredNativeDebugJob } from '../interfaces/internal/trace-diagnosis-records';
import type { DiagnosisAnalyzerRef, DiagnosisEvidence, DiagnosisRun } from '../interfaces/diagnosis-service';
import type { DiagnosisExecutionBinding, DiagnosisJson, DiagnosisPluginRegistry, DiagnosisPluginRunService, DiagnosisPluginSubmission,
  DiagnosisPluginDescriptor, DiagnosisProgressInput, DiagnosisRunProtocol, DiagnosisSourceSubmission, DiagnosisCapability } from '../interfaces/diagnosis-plugin-service';
import { assertJson, pluginError, pluginSubmission, validPluginKey, validateOptions, validatePluginResult } from '../validation/diagnosis-plugin-input';
import { diagnosisIdentifier } from '../validation/diagnosis-input';
import type { DiagnosisEvidenceAccess } from '../interfaces/diagnosis-evidence-service';
import { diagnosisError } from '../validation/diagnosis-input';
import { createNativeDebugWorker } from './native-debug-worker';
import type { NativeDebugReporter } from '../interfaces/internal/native-debug';
const kind = 'diagnosis' as const;
export const diagnosisPluginRunPrefix = 'diagnosis-run-';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const invalidResume = () => diagnosisError('DIAGNOSIS_RESUME_UNAVAILABLE', 'conflict',
  'This diagnosis has no completed anomaly scan available to resume.');
const missing = () => diagnosisError('DIAGNOSIS_RUN_NOT_FOUND', 'not-found', 'The diagnosis run was not found.');
const status = (job: StoredNativeDebugJob): DiagnosisRun['state'] => job.status === 'pending' ? 'queued' : job.status === 'done' ? 'completed' : job.status === 'skipped' ? 'cancelled' : job.status;
interface SavedScan { sourceRunId: string; artifact: ArtifactRef }
interface Input {
  submission: DiagnosisPluginSubmission;
  binding: DiagnosisExecutionBinding;
  origin?: DiagnosisSourceSubmission;
  savedScan?: SavedScan;
}
async function* bytes(value: unknown) { yield Buffer.from(JSON.stringify(value)); }
export function createDiagnosisPluginRuns(options: {
  records: TraceDiagnosisRecords; registry: DiagnosisPluginRegistry; defaultAnalyzer: DiagnosisAnalyzerRef; artifacts: ArtifactStore;
  evidence: DiagnosisEvidenceAccess;
  selectModel?(context: WorkspaceContext): Promise<string>;
  logger: Logger; reportError: NativeDebugReporter; instanceId: string;
}) {
  const { records, registry, artifacts, logger, instanceId } = options;
  if (!registry.get(options.defaultAnalyzer)) throw new Error('The default diagnosis analyzer is not registered.');
  function requirePlugin(ref: DiagnosisAnalyzerRef, digest?: string) {
    const plugin = registry.get(ref);
    if (!plugin) throw diagnosisError('DIAGNOSIS_ANALYZER_UNAVAILABLE', 'unsupported-operation', 'The requested analyzer version is unavailable.');
    if (digest && plugin.descriptor.digest !== digest) throw diagnosisError('DIAGNOSIS_ANALYZER_CHANGED', 'conflict', 'The bound analyzer implementation is no longer available.');
    return plugin;
  }
  function selectPlugin(input: DiagnosisPluginSubmission) {
    const preferred = requirePlugin(input.analyzer ?? options.defaultAnalyzer);
    const kinds = new Set(input.evidence.map(e => e.kind ?? (e.traceId ? 'trace' : 'artifact')));
    const supports = (descriptor: DiagnosisPluginDescriptor) => descriptor.requiredEvidence.every(kind => kinds.has(kind));
    if (input.analyzer || supports(preferred.descriptor)) return preferred;
    const matches = registry.list().filter(entry => entry.ref.key !== 'team-evidence' && supports(entry));
    if (matches.length > 1) throw diagnosisError('DIAGNOSIS_ANALYZER_AMBIGUOUS', 'conflict', 'More than one diagnosis method supports these evidence kinds. Configure an explicit default.');
    return matches.length === 1 ? requirePlugin(matches[0].ref) : preferred;
  }
  async function checkCapability(context: WorkspaceContext, input: DiagnosisPluginSubmission): Promise<DiagnosisCapability> {
    const plugin = selectPlugin(input);
    validateOptions(input.options ?? {}, plugin.descriptor.optionsSchema);
    const kinds = new Set(input.evidence.map(e => e.kind ?? (e.traceId ? 'trace' : 'artifact')));
    const missingEvidence = plugin.descriptor.requiredEvidence.filter(kind => !kinds.has(kind));
    if (missingEvidence.length) return { available: false, missingEvidence, code: 'DIAGNOSIS_EVIDENCE_REQUIRED' };
    for (const source of input.evidence) await options.evidence.read(context, source);
    return { available: true, missingEvidence: [] };
  }
  async function prepare(context: WorkspaceContext, input: DiagnosisPluginSubmission): Promise<DiagnosisExecutionBinding> {
    const plugin = selectPlugin(input);
    const capability = await checkCapability(context, input);
    if (!capability.available) throw diagnosisError(capability.code!, 'invalid-content', 'The analyzer requires additional evidence kinds.');
    const modelKey = plugin.descriptor.requiresModel ? await options.selectModel?.(context) : undefined;
    if (plugin.descriptor.requiresModel && !modelKey) throw diagnosisError('DIAGNOSIS_MODEL_REQUIRED', 'unavailable', 'Configure a platform model before starting diagnosis.');
    return { descriptor: clone(plugin.descriptor), ...(modelKey && { modelKey }) };
  }
  async function read(context: WorkspaceContext, ref: ArtifactRef) {
    if (ref.sizeBytes <= 0 || ref.sizeBytes > 64 * 1024 ** 2) throw diagnosisError('DIAGNOSIS_ARTIFACT_INVALID', 'unavailable', 'The diagnosis artifact exceeds its read limit.');
    const parts: Uint8Array[] = []; let size = 0;
    for await (const part of await artifacts.read(context, ref)) { size += part.length; if (size > ref.sizeBytes) throw diagnosisError('DIAGNOSIS_ARTIFACT_INVALID', 'unavailable', 'Diagnosis artifact size mismatch.'); parts.push(part); }
    if (size !== ref.sizeBytes) throw diagnosisError('DIAGNOSIS_ARTIFACT_INVALID', 'unavailable', 'Diagnosis artifact is incomplete.');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size))) as unknown;
  }
  async function execute(context: WorkspaceContext, id: string, input: DiagnosisPluginSubmission, binding: DiagnosisExecutionBinding,
    checkpoint?: (run: DiagnosisRun) => Promise<void>, origin?: DiagnosisSourceSubmission, savedScan?: SavedScan): Promise<DiagnosisRun> {
    const plugin = requirePlugin(binding.descriptor.ref, binding.descriptor.digest);
    const protocol: DiagnosisRunProtocol = { version: 1, binding: clone(binding), input: { executionId: input.executionId, options: clone(input.options ?? {}) }, stages: [], events: [], artifacts: {} };
    const base = { id, ...(savedScan && { resumedFromRunId: savedScan.sourceRunId }), analyzer: binding.descriptor.ref, evidence: input.evidence, ...(origin && { source: origin.source, contexts: origin.contexts }) };
    const save = () => checkpoint?.(clone({ ...base, state: 'running' as const, protocol }));
    const publishedArtifacts = new Map<string,string>();
    let queue = Promise.resolve(); let closed = false; let seq = 0; let eventCount = 0;
    const allowed = new Set(input.evidence.map(source => hash(source)));
    async function publish(event: DiagnosisProgressInput) {
      context.signal?.throwIfAborted();
      if (closed) throw pluginError('The diagnosis event stream is closed.');
      assertJson(event);
      if(event.type!=='artifact'&&event.details!==undefined&&(!event.details||Array.isArray(event.details)||typeof event.details!=='object'))throw pluginError('Invalid diagnosis event details.');
      if (++eventCount > 10_000 || !validPluginKey(event.stageId)) throw pluginError('Invalid diagnosis progress event.');
      const at = new Date().toISOString();
      const stage = protocol.stages.find(item => item.id === event.stageId);
      let message: string;
      if (event.type === 'stage') {
        if (!['running','completed','failed','skipped'].includes(event.state) || !event.title?.trim() || event.title.length > 200 || !stage && protocol.stages.length >= 100 || stage && stage.state !== 'running') throw pluginError('Invalid diagnosis stage transition.');
        const value = { id: event.stageId, title: event.title, state: event.state, updatedAt: at, ...(event.details && { details: event.details }) };
        if (stage) protocol.stages[protocol.stages.indexOf(stage)] = value; else protocol.stages.push(value);
        message = event.title;
      } else {
        if (!stage || stage.state !== 'running') throw pluginError('Publish activity and artifacts within a running stage.');
        if (event.type === 'activity') {
          if (typeof event.message !== 'string' || event.message.length > 4000) throw pluginError('Invalid diagnosis activity.');
          message = event.message;
        } else if (event.type === 'artifact') {
          if (!validPluginKey(event.key) || !['progress','final'].includes(event.visibility) || Buffer.byteLength(JSON.stringify(event.content)) > 64 * 1024 ** 2) throw pluginError('Invalid diagnosis artifact.');
          const prior = protocol.artifacts[event.key];
          if (prior && prior.visibility !== event.visibility) throw pluginError('Diagnosis artifact visibility cannot change.');
          const digest=hash({content:event.content,visibility:event.visibility,...(event.schema&&{schema:event.schema})});
          if(publishedArtifacts.get(event.key)===digest)return;
          protocol.artifacts[event.key] = { artifact: await artifacts.put(context, bytes(event.content)), visibility: event.visibility, ...(event.schema && { schema: event.schema }) };
          publishedArtifacts.set(event.key,digest);
          message = event.key;
        } else throw pluginError('Unsupported diagnosis progress event.');
      }
      const details = event.type === 'artifact' ? undefined : event.details;
      protocol.events = [...protocol.events, { seq: ++seq, at, runId: id, requestId: context.requestId, analyzer: binding.descriptor.ref, type: event.type, stageId: event.stageId, message, ...(details && { details }) }].slice(-300);
      await save();
      if (event.type === 'stage') logger.log('info', 'Diagnosis stage changed', { requestId: context.requestId, jobId: id, module: 'diagnosis', instanceId }, { operation: 'diagnosis.stage', analyzerKey: binding.descriptor.ref.key, analyzerVersion: binding.descriptor.ref.version, count: seq, stageId:event.stageId, status:event.state });
      else logger.log('debug','Diagnosis progress saved',{requestId:context.requestId,jobId:id,module:'diagnosis',instanceId},{operation:'diagnosis.'+event.type,stageId:event.stageId,count:seq});
    }
    await save();
    let result;
    try {
      const restored = savedScan && await read(context, savedScan.artifact);
      if (savedScan && (!plugin.supportsSavedScan || !Array.isArray(restored))) throw invalidResume();
      result = await plugin.analyze(context, { protocolVersion: 1, evidence: clone(input.evidence), executionId: input.executionId, options: clone(input.options ?? {}), modelKey: binding.modelKey, ...(Array.isArray(restored) && { savedScan: restored }), ...(origin && { contexts: clone(origin.contexts) }) }, {
        async readEvidence(source) { if (!allowed.has(hash(source))) throw diagnosisError('DIAGNOSIS_EVIDENCE_FORBIDDEN', 'forbidden', 'The evidence was not bound to this task.'); return options.evidence.read(context, clone(source)); },
        publish(event) { const next = queue.then(() => publish(event)); queue = next; return next; },
      });
      await queue;
    } catch (error) { await queue.catch(() => {}); throw error; } finally { closed = true; }
    context.signal?.throwIfAborted();
    if (protocol.stages.some(stage => stage.state === 'running' || stage.state === 'failed')) throw pluginError('The analyzer left an incomplete stage.', 'DIAGNOSIS_RESULT_INVALID');
    validatePluginResult(result, binding.descriptor);
    const citations = [...result.findings.flatMap(finding => finding.evidence), ...result.report.sections.flatMap(section => section.type === 'evidence' ? section.references : [])];
    for (const source of citations) if (!source || !source.artifact || !allowed.has(hash(source))) throw pluginError('The finding cites unbound evidence.', 'DIAGNOSIS_RESULT_INVALID');
    protocol.result = clone(result);
    const report = await artifacts.put(context, bytes({ format: 'agent-insight.diagnosis-report', protocolVersion: 1, analyzer: binding.descriptor.ref, analyzerDigest: binding.descriptor.digest, evidence: input.evidence, result }));
    return { ...base, state: 'completed', protocol, report, findings: result.findings, ...(result.skills && { skills: result.skills }) };
  }
  /** Only a published scan from an interrupted root-cause run is a valid checkpoint. */
  function checkpointFor(job: StoredNativeDebugJob) {
    if (job.status !== 'failed' && job.status !== 'skipped') return;
    const input = job.input as Input;
    const protocol = (job.result as DiagnosisRun | undefined)?.protocol;
    const scan = protocol?.artifacts.scan;
    if (scan?.visibility === 'progress' &&
        protocol?.stages.some(stage => stage.id === 'scan' && stage.state === 'completed') &&
        registry.get(input.binding.descriptor.ref)?.supportsSavedScan) return scan.artifact;
  }
  function view(job: StoredNativeDebugJob): DiagnosisRun {
    const input = job.input as Input;
    const saved = job.result as DiagnosisRun | undefined;
    const state = status(job);
    const protocol = saved?.protocol ?? { version: 1 as const, binding: input.binding, input: { executionId: input.submission.executionId, options: input.submission.options ?? {} }, stages: [], events: [], artifacts: {} };
    return { ...saved, ...(input.savedScan && { resumedFromRunId: input.savedScan.sourceRunId }),
      ...(checkpointFor(job) && { canResumeRootCause: true }), ...(input.origin && { source: clone(input.origin.source), contexts: clone(input.origin.contexts) }), id: job.id, createdAt: job.createdAt, state, analyzer: input.binding.descriptor.ref, evidence: input.submission.evidence, protocol: {
      ...protocol, artifacts: Object.fromEntries(Object.entries(protocol.artifacts).filter(([,item]) => item.visibility === 'progress' || state === 'completed')), stages: protocol.stages.map(stage => stage.state === 'running' && (state === 'failed' || state === 'cancelled') ? { ...stage, state: state === 'failed' ? 'failed' : 'skipped' } : stage),
    }, ...(job.error && { failure: job.error }) };
  }
  const workOnce = createNativeDebugWorker(records, [kind], options.reportError, async (context, job) => {
    const input = job.input as Input;
    return execute(context, job.id, input.submission, input.binding, async run => {
      if (!await records.progress(context, job, run)) throw diagnosisError('DIAGNOSIS_LEASE_LOST', 'conflict', 'The diagnosis execution lease is no longer valid.');
    }, input.origin, input.savedScan);
  }, { logger, instanceId });
  function sourceOperation(source: DiagnosisSourceSubmission['source'], key: string) {
    diagnosisIdentifier(source.type, 'source type'); diagnosisIdentifier(source.id, 'source ID');
    return hash([source.type, source.id, key]);
  }
  async function findSourceRun(context: WorkspaceContext, source: DiagnosisSourceSubmission['source'], key: string, digest: string) {
    const job = await records.previouslySubmitted(context, kind, sourceOperation(source, key), digest);
    return job && view(job);
  }
  async function accept(context: WorkspaceContext, request: DiagnosisPluginSubmission, key: string, origin?: DiagnosisSourceSubmission, savedScan?: SavedScan): Promise<{ id: string }> {
    request = pluginSubmission(request);
    if (!key || !/^[!-~]{1,256}$/.test(key) || key.includes(',')) throw pluginError('Submit a valid Idempotency-Key header.');
    if (origin) {
      assertJson(origin);
      if (!/^[a-f0-9]{64}$/.test(origin.digest) || !Array.isArray(origin.contexts) || origin.contexts.length > 16) throw pluginError('Invalid diagnosis source snapshot.');
      for (const snapshot of origin.contexts) {
        diagnosisIdentifier(snapshot.schema.type, 'context schema'); diagnosisIdentifier(snapshot.schema.version, 'context version');
        if (!snapshot.value || Array.isArray(snapshot.value) || typeof snapshot.value !== 'object') throw pluginError('Invalid diagnosis context.');
      }
      if (Buffer.byteLength(JSON.stringify(origin)) > 16 * 1024 ** 2) throw pluginError('Diagnosis source snapshot exceeds its size limit.');
      origin = clone(origin);
    }
    const operationKey = savedScan ? hash(['resume', savedScan.sourceRunId, key]) : origin ? sourceOperation(origin.source, key) : key;
    const digest = savedScan ? hash([request, origin?.digest, savedScan]) : origin?.digest ?? hash(request);
    const previous = await records.previouslySubmitted(context, kind, operationKey, digest);
    if (previous) return { id: previous.id };
    if (request.analyzer) validateOptions(request.options ?? {}, requirePlugin(request.analyzer).descriptor.optionsSchema);
    const input = await options.evidence.prepare(context, request, 'diagnosis:' + hash([operationKey, digest]));
    if (input.analyzer?.key === 'team-evidence' && !origin) {
      throw pluginError('Select the scoring evidence from an experiment case.');
    }
    const binding = await prepare(context, input);
    const submission = clone({ ...input, analyzer: binding.descriptor.ref });
    const subjectId = origin ? hash(origin.source) : undefined;
    const job = await records.submit(context, kind, { subjectId, key: operationKey, digest,
      fingerprint: hash([submission, binding, origin ?? null, ...(savedScan ? [savedScan] : [])]), input: { submission, binding, ...(origin && { origin }), ...(savedScan && { savedScan }) } satisfies Input });
    logger.log('info', 'Diagnosis request accepted', { requestId: context.requestId, jobId: job.id, module: 'diagnosis', instanceId },
      { operation: 'diagnosis.submit', analyzerKey: binding.descriptor.ref.key, analyzerVersion: binding.descriptor.ref.version });
    return { id: job.id };
  }
  const service: DiagnosisPluginRunService = {
    async listAnalyzers() { return { defaultAnalyzer: options.defaultAnalyzer, analyzers: registry.list() }; },
    startRun: (context, request, key) => accept(context, request, key),
    async resumeRun(context, id, key) {
      const job = await records.job(context, kind, id);
      if (!job) throw missing();
      const artifact = checkpointFor(job);
      if (!artifact) throw invalidResume();
      const { submission, origin } = job.input as Input;
      return accept(context, submission, key, origin, { sourceRunId: id, artifact });
    },
    async getRun(context, id) { const job = await records.job(context, kind, id); if (!job) throw missing(); return view(job); },
    async listRuns(context, analyzer) { return (await records.listJobs(context, kind)).map(view).filter(run => !analyzer || run.analyzer?.key === analyzer.key && run.analyzer.version === analyzer.version); },
    async stopRun(context, id) { await service.getRun(context, id); await records.cancel(context, kind, id); logger.log('info', 'Diagnosis stop requested', { requestId: context.requestId, jobId: id, module: 'diagnosis', instanceId, code: 'DIAGNOSIS_STOP_REQUESTED' }, { operation: 'diagnosis.stop' }); return service.getRun(context, id); },
    async deleteRuns(context, ids) {
      if (!ids.length || ids.length > 100 || ids.some(id => !id.startsWith(diagnosisPluginRunPrefix))) throw pluginError('Select valid diagnosis runs.');
      for (const id of ids) await service.getRun(context, id);
      return records.deleteDiagnosisRuns(context, ids.map(id => ({ id, kind })));
    },
    async getArtifact(context, id, key) {
      return readRunArtifact(context, await service.getRun(context, id), key);
    },
  };
  async function readRunArtifact(context: WorkspaceContext, run: DiagnosisRun, key: string) {
    const item=run.protocol?.artifacts[key];
    if(!item)throw diagnosisError('DIAGNOSIS_ARTIFACT_NOT_FOUND','not-found','The diagnosis artifact was not found.');
    if(item.visibility==='final'&&run.state!=='completed')throw diagnosisError('DIAGNOSIS_ARTIFACT_NOT_READY','conflict','The final diagnosis report has not been published.');
    return read(context,item.artifact);
  }
  async function restoreLinks(context: WorkspaceContext, run: DiagnosisRun): Promise<DiagnosisRun> {
    const protocol = run.protocol;
    if (run.state !== 'completed' || !protocol?.result) return run;
    const plugin = registry.get(protocol.binding.descriptor.ref);
    if (!plugin?.restoreLinks) return run;
    try {
      const result = await plugin.restoreLinks(protocol.result, key => readRunArtifact(context, run, key));
      if (!result) return run;
      validatePluginResult(result, protocol.binding.descriptor);
      const allowed = new Set(run.evidence?.map(hash));
      if (result.findings.some(item => item.evidence.some(ref => !allowed.has(hash(ref))))) return run;
      return { ...run, findings: result.findings, protocol: { ...protocol, result } };
    } catch (error) {
      context.signal?.throwIfAborted();
      // A missing legacy artifact must not prevent reading the original report.
      logger.log('warn', 'Diagnosis optimization links unavailable', {
        requestId: context.requestId, jobId: run.id, module: 'diagnosis', instanceId,
      }, { operation: 'diagnosis.restore-links' });
      return run;
    }
  }
  return { ...service, viewJob:view, restoreLinks, prepare, checkCapability, execute,
    startSourceRun: accept,
    findSourceRun,
    async listSourceRuns(context: WorkspaceContext, source: DiagnosisSourceSubmission['source']) {
      return (await records.listJobs(context, kind, hash(source))).map(view);
    }, readRunArtifact, workOnce, matchesRunId: (id: string) => id.startsWith(diagnosisPluginRunPrefix) };
}
