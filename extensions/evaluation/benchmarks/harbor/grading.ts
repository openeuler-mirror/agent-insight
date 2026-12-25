import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import type { BuiltinEvaluatorDependencies } from '../../evaluators';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { ArtifactRef } from '../../../../packages/core/foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../../../packages/core/foundation/storage';
import type { GradingItem, GradingSandbox } from '../../../../packages/core/evaluation/interfaces/internal/grading-sandbox';
import type { CustomExperimentEvaluators, EvaluatorTraceStep } from '../../../../packages/core/evaluation/interfaces/internal/trajectory-custom-evaluators';
import type { EvaluationEvidenceReader, EvaluatorResult } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { maxSkillRequestBytes } from '../../../../packages/core/evaluation/interfaces/evaluator-skill-runner';

import { gradingModel, type GradingModels } from './grading-model';
import { createVerifierRuntime } from './verifier-runtime';
import { withVerifierCode } from './verifier-code';

interface Options {
  image: string;
  allowPull?: boolean;
  python: string;
  concurrency: number;
  artifacts: Pick<ArtifactStore, 'read'>;
  builtin: BuiltinEvaluatorDependencies;
  custom: Pick<CustomExperimentEvaluators, 'recordTrace'> & { models?: GradingModels };
}

async function read(context: WorkspaceContext, artifacts: Options['artifacts'], ref: ArtifactRef, limit: number) {
  if (ref.projectId !== context.projectId || ref.sizeBytes > limit) throw new Error('Invalid grading artifact');
  const chunks = [];
  let size = 0;
  for await (const chunk of await artifacts.read(context, ref)) {
    size += chunk.length;
    if (size > ref.sizeBytes) throw new Error('Invalid artifact size');
    chunks.push(chunk);
  }
  if (size !== ref.sizeBytes) throw new Error('Incomplete artifact');
  return JSON.parse(Buffer.concat(chunks).toString());
}

// The verifier gets an item index. Model credentials, storage locations and authorization stay here.
function gateway(options: Options, context: WorkspaceContext, items: readonly GradingItem[], reader: EvaluationEvidenceReader,
  models: (ReturnType<typeof gradingModel> | undefined)[], steps: EvaluatorTraceStep[][]) {
  const { builtin } = options;
  return async (frame: string) => {
    const { id, index, method, args } = JSON.parse(frame);
    if (!Number.isSafeInteger(index) || !items[index] || !Number.isSafeInteger(id) || !Array.isArray(args)) throw new Error('Invalid grading request');
    const item = items[index];
    const pinned = item.custom;
    const input = item.input;
    let judge: EvaluatorTraceStep['judge'];
    async function invoke() {
      context.signal?.throwIfAborted();
      switch (method) {
        case 'evidence':
          if (input.trajectory) return reader.read(context, input.trajectory, args[0] ?? undefined);
          break;
        case 'teamEvidence':
          if (!pinned && item.ref.key === 'preset-team-checks' && input.trajectory) {
            return reader.readTeam?.(context, input.trajectory);
          }
          break;
        case 'bundle': {
          const ref = pinned?.skills?.find(skill => skill.bundle?.digest === args[0])?.bundle;
          if (ref) return read(context, options.artifacts, ref, maxSkillRequestBytes);
          break;
        }
        case 'bindModel':
          if (pinned) return models[index]!.start();
          break;
        case 'forwardModel':
          if (pinned) return models[index]!.forward(args[0], args[1]);
          break;
        case 'runEvents':
          if (pinned) return models[index]!.finish(args[0], args[1]);
          break;
        case 'judge':
          if (!pinned && builtin.judge) return builtin.judge(context, { ...args[0], directOnly: true },
            steps[index].length < 128 && options.custom.recordTrace ? call => { judge = call; } : undefined);
          break;
        case 'search':
          if (!pinned) return builtin.search?.(context, args[0]);
          break;
        case 'faults':
          if (!pinned && input.trajectory?.traceId === args[1]) return builtin.readFaultEvents?.(context, args[0], args[1]) ?? [];
          break;
        case 'skill':
          if (!pinned) return builtin.readSkill?.(context, args[0], args[1] ?? undefined, args[2]);
          break;
        case 'points':
        case 'recordPoints':
          if (!pinned && input.referenceDatasetId === args[0] && input.caseId === args[1]) {
            return method === 'points' ? builtin.referencePointCache?.read(context, args[0], args[1], args[2])
              : builtin.referencePointCache?.record(context, args[0], args[1], args[2], args[3]) ?? args[3];
          }
      }
      throw new Error('Unsupported grading operation');
    }
    const startedAt = Date.now();
    try { return JSON.stringify({ id, value: await invoke() }); }
    catch (error) {
      const definition = error instanceof ApplicationError ? error.definition : undefined;
      return JSON.stringify({ id, failed: true, definition });
    } finally {
      if (!pinned && steps[index].length < 128) {
        steps[index].push({ name: judge?.stage ?? method, kind: method === 'judge' ? 'llm' : 'tool',
          ...(judge && { judge }), startedAt, endedAt: Date.now() });
      }
    }
  };
}

interface TrialLaunch {
  image: string;
  script: string;
  args: string[];
}

async function run(options: Options, context: WorkspaceContext, items: readonly GradingItem[], reader: EvaluationEvidenceReader,
  launch: TrialLaunch, source?: ArtifactRef) {
  const archive = source && await read(context, options.artifacts, source, 2 * 1024 ** 2);
  if (source && (!archive?.sourceTrial || items.some(item => item.input.output !== archive.answer))) throw new Error('Missing grading evidence');
  const request = JSON.stringify({ image: launch.image, items, source: archive });
  if (Buffer.byteLength(request) > 64 * 1024 ** 2) throw new Error('Grading plan too large');
  const deadline = AbortSignal.timeout(1_860_000);
  const signal = context.signal ? AbortSignal.any([deadline, context.signal]) : deadline;
  signal.throwIfAborted();
  const child = spawn(options.python, ['-I', '-B', launch.script, ...launch.args], {
    stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST,
      DOCKER_CONTEXT: process.env.DOCKER_CONTEXT, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
  });
  const socket = child.stdio[3] as Duplex;
  const models = items.map(item => item.custom && gradingModel({ ...context, signal }, options.custom.models, item.custom,
    (item.settings?.timeoutSeconds ?? item.defaults?.timeoutSeconds ?? 300) * 1000));
  const steps: EvaluatorTraceStep[][] = items.map(() => []);
  const gatewayCall = gateway(options, { ...context, signal }, items, reader, models, steps);
  const lines = createInterface({ input: socket });
  const cancel = () => {
    // A second SIGTERM during Harbor cleanup can interrupt Docker teardown.
    if (!child.killed) child.kill('SIGTERM');
    lines.close();
    socket.destroy();
  };
  const done = new Promise<boolean>(resolve => {
    child.once('error', () => { lines.close(); resolve(false); });
    child.once('close', code => { lines.close(); resolve(code === 0); });
  });
  const chunks: Buffer[] = [];
  let size = 0;
  lines.on('error', cancel);
  socket.on('error', cancel);
  child.stdin!.on('error', cancel);
  child.stdout!.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > 16 * 1024 ** 2) cancel();
    else chunks.push(chunk);
  });
  signal.addEventListener('abort', cancel, { once: true });
  try {
    child.stdin!.end(request);
    for await (const line of lines) {
      const result = await gatewayCall(line);
      signal.throwIfAborted();
      socket.write(result + '\n');
    }
    if (!await done) throw new Error('Harbor verifier failed');
    signal.throwIfAborted();
    const { trialId, results, rewards } = JSON.parse(Buffer.concat(chunks).toString().trim().split('\n').at(-1)!);
    if (!trialId || !Array.isArray(results) || results.length !== items.length) throw new Error('Incomplete grading results');
    const verified = results.map((row: EvaluatorResult, i: number) => {
      const { input, ref } = items[i];
      if (row.caseId !== input.caseId || row.evaluator.key !== ref.key || row.evaluator.version !== ref.version ||
          (row.status === 'scored' ? !Number.isFinite(row.score) || row.score !== rewards[i] ||
            !Number.isFinite(row.minimum) || !Number.isFinite(row.maximum) || row.score < row.minimum || row.score > row.maximum
            : row.status !== 'unscored' || !row.reason || rewards[i] !== undefined)) throw new Error('Invalid grading result');
      return { ...row, evidence: { ...row.evidence, ...(models[i]?.model && { judgeModel: models[i].model }), gradingTrialId: trialId, ...(source && { sourceTrialId: archive.sourceTrial.result.id }) } };
    });
    // Only publish a Trace for a validated reward. A rule can finish without a model/tool call.
    return Promise.all(verified.map(async (entry: EvaluatorResult & { gradingTime?: Pick<EvaluatorTraceStep, 'startedAt' | 'endedAt'> }, i: number) => {
      const { gradingTime, evaluationTraceId: _untrustedTraceId, ...row } = entry;
      const { input, ref, custom, recorded } = items[i];
      if (!gradingTime || !options.custom.recordTrace) return row;
      const otlp = models[i]?.trace(input.caseId, trialId);
      if (recorded && !otlp) return row;
      const evaluationTraceId = await options.custom.recordTrace(context, {
        evaluator: custom ?? { id: ref.key, version: ref.version, name: ref.key },
        caseId: input.caseId, gradingTrialId: trialId, timing: gradingTime, steps: steps[i], otlp,
        input: input.taskInput ?? input.caseId,
        output: row.status === 'scored' ? String(row.score) : row.failureCode ?? 'unscored',
      });
      return { ...row, ...(evaluationTraceId && { evaluationTraceId }),
        ...(recorded && { evidence: { ...row.evidence, durationMs: gradingTime.endedAt - gradingTime.startedAt } }) };
    }));
  } finally {
    signal.removeEventListener('abort', cancel);
    if (child.exitCode === null) cancel();
    await done;
  }
}

interface TrialRuntime {
  warmup(): Promise<string>;
  prepare(): Promise<string>;
  withTrial<T>(id: string, signal: AbortSignal | undefined, execute: (launch: TrialLaunch) => Promise<T>): Promise<T>;
}

export function createHarborGradingSandbox(options: Options) {
  return createTrialGradingSandbox(options, {
    ...createVerifierRuntime(options.image, options.allowPull === true),
    withTrial: (image, signal, execute) => withVerifierCode(image, signal, stage => execute({
      image, script: fileURLToPath(new URL('./grading_trial.py', import.meta.url)), args: [stage],
    })),
  });
}

export function createTrialGradingSandbox(options: Options, runtime: TrialRuntime): GradingSandbox & Pick<TrialRuntime, 'prepare' | 'warmup'> {
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 64) throw new Error('Invalid grading capacity');
  let free = options.concurrency;
  const queue = new Set<() => void>();
  return { prepare: runtime.prepare, warmup: runtime.warmup, async grade(context, items, reader, source) {
    context.signal?.throwIfAborted();
    if (!items.length || items.some(item => item.input.caseId !== items[0].input.caseId)) throw new Error('Invalid grading group');
    if (free) free--;
    else await new Promise<void>((resolve, reject) => {
      const wake = () => { context.signal?.removeEventListener('abort', abort); resolve(); };
      const abort = () => { queue.delete(wake); reject(context.signal?.reason); };
      context.signal?.addEventListener('abort', abort, { once: true });
      queue.add(wake);
    });
    try {
      const scope = { ...context, workspaceId: 'workspaceId' in context && typeof context.workspaceId === 'string'
        ? context.workspaceId : context.projectId };
      const id = await runtime.prepare();
      return await runtime.withTrial(id, context.signal, launch => run(options, scope, items, reader, launch, source));
    } finally {
      const next = queue.values().next().value;
      if (next) { queue.delete(next); next(); }
      else free++;
    }
  } };
}
