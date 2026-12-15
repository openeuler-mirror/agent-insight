import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { DeviceCommandDeliveryService, DeviceCommandService } from '../../foundation/device-commands/device-command-service';
import type { DeviceSocketRequest, DeviceSocketState } from '../../foundation/device-protocol/schemas/socket';
import { codingDemoInput, codingDemoAcceptance, codingDemoCapability, type CodingDemoInput } from '../../foundation/device-protocol/coding-demo';
import type { ArtifactStore } from '../../foundation/storage/interfaces/artifacts/store';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import type { DemoFiles, DemoRunReceipt } from '../interfaces/internal/coding-demo-device-runs';
import type { DemoAcceptance, DemoRunView } from '../interfaces/types';

const limit = 2 * 1024 * 1024;
const invalid = () => new ApplicationError({ code: 'CODING_DEMO_RESULT_INVALID', category: 'invalid-input',
  safeMessage: 'Invalid Coding Demo command or result.', retryable: false });
const resultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('processed'), acceptance: codingDemoAcceptance, trace: z.unknown().optional() }),
  z.object({ outcome: z.literal('failed'), error: z.object({
    code: z.string(), message: z.string(), error_id: z.string(), request_id: z.string(), retryable: z.boolean(),
  }) }),
]);
const span = z.object({ traceId: z.string(), spanId: z.string(), parentSpanId: z.string().optional() }).passthrough();
const tracePacket = z.object({ resourceSpans: z.array(z.object({ scopeSpans: z.array(z.object({ spans: z.array(span) })) })) });
interface ResultArtifact { readonly acceptance: DemoAcceptance; readonly traceId: string | null }
type Frame = Extract<DeviceSocketRequest, { type: 'ACK' | 'RESULT' }>;

export function createCodingDemoDeviceRuns(
  commands: DeviceCommandService & DeviceCommandDeliveryService,
  artifacts: ArtifactStore, observation: Pick<ObservationService, 'acceptOtlp'>,
) {
  function put(context: WorkspaceContext, value: unknown) {
    return artifacts.put(context, (async function* () { yield Buffer.from(JSON.stringify(value)); })());
  }

  async function read(context: WorkspaceContext, ref: ArtifactRef): Promise<unknown> {
    if (ref.sizeBytes > limit) throw invalid();
    let size = 0;
    const chunks: Uint8Array[] = [];
    for await (const chunk of await artifacts.read(context, ref)) {
      size += chunk.length;
      if (size > ref.sizeBytes) throw invalid();
      chunks.push(chunk);
    }
    if (size !== ref.sizeBytes) throw invalid();
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  const parseInput = (data: unknown) => {
    const input = codingDemoInput.safeParse(data);
    if (!input.success) throw invalid();
    return input.data;
  };

  async function status(context: WorkspaceContext, device: string, messageId: string) {
    return commands.getReceipt(context, device, messageId);
  }

  async function enqueue(context: WorkspaceContext, sessionId: string, clientId: string, run: DemoRunView,
    files: DemoFiles, skill?: string) {
    const traceId = createHash('sha256').update(JSON.stringify([context.projectId, context.workspaceId, run.id])).digest('hex').slice(0, 32);
    const input = parseInput({ sessionId, runId: run.id, step: run.step, traceId, files, ...(skill && { skill }) });
    const payload = await put(context, input);
    await commands.enqueue(context, clientId, {
      ...codingDemoCapability, messageId: run.id, correlationId: sessionId, payload,
    }, run.id);
  }

  return {
    enqueue,
    async ensure(context: WorkspaceContext, sessionId: string, clientId: string, run: DemoRunView,
      files: DemoFiles, skill?: string) {
      try {
        await status(context, clientId, run.commandId ?? run.id);
        return;
      } catch (error) {
        // A crash between persisting the run and enqueuing the command leaves no receipt.
        // Re-enqueue with the same messageId/key so the device can still pick it up.
        if (!(error instanceof ApplicationError && error.definition.code === 'DEVICE_COMMAND_NOT_FOUND')) throw error;
      }
      await enqueue(context, sessionId, clientId, run, files, skill);
    },
    async result(context: WorkspaceContext, device: string, id: string): Promise<DemoRunReceipt> {
      try {
        const receipt = await status(context, device, id);
        if (receipt.state === 'processed') {
          if (!receipt.result) throw invalid();
          const value = await read(context, receipt.result) as ResultArtifact;
          const acceptance = codingDemoAcceptance.safeParse(value?.acceptance);
          if (!acceptance.success) throw invalid();
          return { state: 'processed' as const, acceptance: acceptance.data, traceId: value.traceId };
        }
        return receipt.state === 'failed'
          ? { state: 'failed', errorCode: receipt.error.code }
          : { state: receipt.state };
      } catch (error) {
        if (error instanceof ApplicationError && error.definition.code === 'DEVICE_COMMAND_NOT_FOUND') return { state: 'missing' as const };
        throw error;
      }
    },
    async claim(context: WorkspaceContext, owner: WorkspaceContext, clientId: string) {
      const command = await commands.claimNext(context, clientId, codingDemoCapability);
      if (!command) return null;
      return { ...command, input: parseInput(await read(owner, command.payload)) };
    },
    async acknowledge(context: WorkspaceContext, clientId: string, frame: Extract<Frame, { type: 'ACK' }>): Promise<DeviceSocketState> {
      const command = await commands.getCommand(context, clientId, frame.messageId);
      if (command.type !== codingDemoCapability.type || command.version !== codingDemoCapability.version) throw invalid();
      const receipt = await commands.acknowledge(context, clientId, frame.messageId, frame);
      return receipt.state === 'queued' ? 'received' : receipt.state;
    },
    async complete(context: WorkspaceContext, owner: WorkspaceContext, clientId: string, frame: Extract<Frame, { type: 'RESULT' }>): Promise<DeviceSocketState> {
      const { messageId, attempt } = frame;
      const command = await commands.getCommand(context, clientId, messageId);
      if (command.type !== codingDemoCapability.type || command.version !== codingDemoCapability.version) throw invalid();
      if (command.attempt !== attempt) throw new ApplicationError({ code: 'DEVICE_COMMAND_ATTEMPT_STALE',
        category: 'conflict', safeMessage: 'The delivery attempt is no longer current.', retryable: false });
      const result = resultSchema.safeParse(frame.result);
      if (!result.success) throw invalid();
      const outcome = result.data;
      if (outcome.outcome === 'failed') {
        await commands.complete(context, clientId, messageId, { messageId, attempt, ...outcome });
        return 'failed';
      }
      const before = await commands.getReceipt(context, clientId, messageId);
      if (before.state === 'processed' && before.result) {
        const prior = await read(owner, before.result) as ResultArtifact;
        if (JSON.stringify(prior.acceptance) !== JSON.stringify(outcome.acceptance)) throw invalid();
        return 'processed';
      }
      if (before.state !== 'received') throw invalid();
      const input: CodingDemoInput = parseInput(await read(context, command.payload));
      if (command.messageId !== input.runId || command.correlationId !== input.sessionId) throw invalid();
      let traceId: string | null = null;
      if (input.step === 'round1' || input.step === 'round2') {
        const packet = tracePacket.safeParse(outcome.trace);
        const spans = packet.success ? packet.data.resourceSpans.flatMap(item => item.scopeSpans.flatMap(scope => scope.spans)) : [];
        if (!spans.length || spans.length > 2000 || spans.some(item => item.traceId !== input.traceId)
          || spans.filter(item => !item.parentSpanId).length !== 1) throw invalid();
        const bytes = Buffer.from(JSON.stringify(outcome.trace));
        if (bytes.length > limit) throw invalid();
        await observation.acceptOtlp(owner, bytes, 'coding-demo:' + messageId);
        traceId = input.traceId;
      } else if (outcome.trace !== undefined) {
        throw invalid();
      }
      const resultRef = await put(owner, { acceptance: outcome.acceptance, traceId } satisfies ResultArtifact);
      await commands.complete(context, clientId, messageId, { messageId, attempt, outcome: 'processed', result: resultRef });
      return 'processed';
    },
  };
}
