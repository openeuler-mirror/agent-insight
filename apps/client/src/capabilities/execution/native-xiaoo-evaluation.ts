import { randomBytes } from 'node:crypto';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { maximumDeviceEvaluationResultBytes, type DeviceEvaluationInput } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { encodeOpenCodeRun } from '../../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { execute, findExecutable, probeCommand, probeEnvironment } from './environment-probe';

type WireTrace = ReturnType<typeof encodeOpenCodeRun>;

export async function xiaoOTraceExecutable() {
  const binary = await findExecutable('xiaoo');
  if (!binary) return;
  const home = homedir();
  const insight = process.env.AGENT_INSIGHT_HOME || join(home, '.agent-insight');
  const config = process.env.XIAOO_CONFIG || join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'xiaoo', 'config.toml');
  try {
    await access(join(insight, 'xiaoo-trace-collector', 'plugin.json'));
    if (!(await readFile(config, 'utf8')).includes('xiaoo-trace-collector')) return;
  } catch { return; }
  const help = await probeCommand(binary, ['--cli', 'run', '--help']);
  if (help && ['--format', '--agent', '--prompt'].every(flag => help.includes(flag))) return binary;
}

const missingTrace = () => new ApplicationError({ code: 'DEVICE_XIAOO_TRACE_UNAVAILABLE', category: 'unavailable',
  safeMessage: '没有捕获到本次 xiaoO 作答的完整 Trace，请检查客户端采集插件。', retryable: false });

export function createNativeXiaoOEvaluationRuntime(binary: string) {
  return {
    async execute(input: DeviceEvaluationInput, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const work = await mkdtemp(join(tmpdir(), 'insight-xiaoo-evaluation-'));
      const token = randomBytes(24).toString('hex');
      let captured: { text: string; trace: WireTrace } | undefined;
      const server = createServer(async (req, res) => {
        if (req.method !== 'POST' || req.url !== '/v1/traces' || req.headers.authorization !== 'Bearer ' + token) {
          res.writeHead(404).end();
          return;
        }
        try {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > maximumDeviceEvaluationResultBytes) { res.writeHead(413).end(); return; }
            chunks.push(chunk);
          }
          const trace: WireTrace = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const root = trace.resourceSpans.flatMap(r => r.scopeSpans.flatMap(s => s.spans)).find(s => !s.parentSpanId);
          const output = root?.attributes.find(a => a.key === 'output')?.value;
          if (output && 'stringValue' in output && output.stringValue.trim() && root?.status?.code !== 2) {
            captured = { text: output.stringValue, trace };
          }
          res.writeHead(200).end('{}');
        } catch { res.writeHead(400).end(); }
      });
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        const { port } = server.address() as AddressInfo;
        const model = input.model?.match(/^([^/]+)\/(.+)$/);
        const args = ['--cli', 'run', '--format', 'json', '--agent', 'defaultagent', '--prompt=' + input.prompt,
          ...(model ? ['--provider', model[1], '--model', model[2]] : []),
          ...(process.env.XIAOO_CONFIG ? ['--config', process.env.XIAOO_CONFIG] : [])];
        await execute(binary, args, {
          cwd: work, timeout: input.timeoutMs, signal, maxBuffer: maximumDeviceEvaluationResultBytes,
          env: { ...probeEnvironment(), AGENT_INSIGHT_HOME: work, AGENT_INSIGHT_CAPTURE_TOKEN: token,
            AGENT_INSIGHT_OTLP_TRACES_URL: 'http://127.0.0.1:' + port + '/v1/traces',
            AGENT_INSIGHT_XIAOO_MODEL: model?.[2] },
        });
        for (let i = 0; i < 15 && !captured; i++) await delay(200, undefined, { signal });
        if (!captured) throw missingTrace();
        return captured;
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof ApplicationError) throw error;
        throw new ApplicationError({ code: 'DEVICE_XIAOO_FAILED', category: 'upstream-failure',
          safeMessage: 'xiaoO 作答失败。请检查客户端 CLI、模型和采集配置。', retryable: false });
      } finally {
        await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
        await rm(work, { recursive: true, force: true });
      }
    },
  };
}
