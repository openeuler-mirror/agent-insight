import { harborHarness } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { runNativeTrial, skillNotVerified, type NativeTrialProvider } from './harbor-native-trial';
import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { maximumDeviceEvaluationResultBytes, type DeviceEvaluationInput } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { encodeOpenCodeRun } from '../../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { spawn } from 'node:child_process';
import { findExecutable, probeCommand, probeEnvironment } from './environment-probe';

type WireTrace = ReturnType<typeof encodeOpenCodeRun>;

function xiaoOConfig() {
  return resolve(process.env.XIAOO_CONFIG || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'xiaoo', 'config.toml'));
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

// xiaoO returns the Markdown body without YAML. Only normalize a successful, matching tool result.
function verifySkill(trace: WireTrace, execution: NonNullable<DeviceEvaluationInput['skillExecution']>) {
  const snapshot = execution.skill;
  let verified = false;
  for (const span of trace.resourceSpans.flatMap(r => r.scopeSpans.flatMap(s => s.spans))) {
    const fields = new Map(span.attributes.map(a => [a.key, 'stringValue' in a.value ? a.value.stringValue : undefined]));
    const tool = fields.get('gen_ai.tool.name');
    if (fields.get('tool.status') === 'error' || span.status?.code === 2) continue;
    if (tool !== 'skill') {
      if (tool && /^(read|read_file|file_read)$/.test(tool) && /SKILL\.md/i.test(fields.get('input') ?? '')) throw skillNotVerified();
      continue;
    }
    if (!snapshot || fields.get('tool.status') !== 'success') throw skillNotVerified();
    let name: unknown;
    try { name = JSON.parse(fields.get('input') ?? '').skill; } catch { throw skillNotVerified(); }
    const markdown = snapshot.files['SKILL.md'];
    const body = markdown.replace(/^\s*---\r?\n[\s\S]*?\n---(?:\r?\n|$)/, '');
    const output = fields.get('agent_insight.skill.output_sha256') ?? digest((fields.get('output') ?? '').trim());
    // Some xiaoO releases append the registry path to the tool output.
    const marker = '<indicator>skill loaded from .xiaoo/skills/' + snapshot.name + '</indicator>';
    if (!body.trim() || name !== snapshot.name ||
        ![body.trim(), body.trim() + '\n' + marker, body.trimStart() + '\n' + marker].some(value => digest(value) === output)) {
      throw skillNotVerified();
    }
    span.name = 'skill';
    span.attributes = span.attributes.filter(a => !a.key.startsWith('skill.') && a.key !== 'tool.status' &&
      a.key !== 'agent_insight.skill.content_sha256');
    span.attributes.push({ key: 'tool.status', value: { stringValue: 'completed' } },
      { key: 'skill.name', value: { stringValue: snapshot.name } },
      { key: 'skill.version', value: { intValue: String(snapshot.version) } },
      { key: 'agent_insight.skill.content_sha256', value: { stringValue: digest(markdown) } });
    verified = true;
  }
  if (snapshot && !verified) throw skillNotVerified();
}

export async function xiaoOTraceExecutable() {
  const binary = await findExecutable('xiaoo');
  if (!binary) return;
  const home = homedir();
  const insight = process.env.AGENT_INSIGHT_HOME || join(home, '.agent-insight');
  const config = xiaoOConfig();
  try {
    await access(join(insight, 'xiaoo-trace-collector', 'plugin.json'));
    if (!(await readFile(config, 'utf8')).includes('xiaoo-trace-collector')) return;
  } catch { return; }
  const help = await probeCommand(binary, ['--cli', 'run', '--help']);
  if (help && ['--format', '--agent', '--prompt'].every(flag => help.includes(flag))) return binary;
}

const missingTrace = () => new ApplicationError({ code: 'DEVICE_XIAOO_TRACE_UNAVAILABLE', category: 'unavailable',
  safeMessage: '没有捕获到本次 xiaoO 作答的完整 Trace，请检查客户端采集插件。', retryable: false });

export function createNativeXiaoOEvaluationRuntime(binary: string, harbor: NativeTrialProvider) {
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
        const runtime = await harbor(signal ?? new AbortController().signal);
        const deadline = AbortSignal.timeout(input.timeoutMs);
        const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const run = async (args: string[], cwd: string, prompt: string, abort: AbortSignal, skillsDir?: string) => {
          abort.throwIfAborted();
          const env = probeEnvironment();
          if (input.skillExecution) {
            const home = join(dirname(cwd), 'home');
            await mkdir(home, { mode: 0o700 });
            if (skillsDir) {
              await mkdir(join(cwd, '.xiaoo'), { mode: 0o700 });
              await symlink(skillsDir, join(cwd, '.xiaoo', 'skills'), 'dir');
            }
            Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XIAOO_CONFIG: join(dirname(cwd), 'tmp/xiaoo.toml') });
            const skill = input.skillExecution.skill;
            const instruction = skill ? 'First call the skill tool with skill "' + skill.name + '" and no arguments. Use only this Skill.'
              : 'Control group. Do not load or read any Skill.';
            prompt = instruction + '\n\n' + prompt;
          }
          await new Promise<void>((resolve, reject) => {
            const child = spawn(binary, [...args, '--prompt=' + prompt,
              ...(env.XIAOO_CONFIG ? ['--config', env.XIAOO_CONFIG] : [])], {
              cwd, detached: true, stdio: 'ignore',
              env: { ...env, PWD: cwd, AGENT_INSIGHT_HOME: work, AGENT_INSIGHT_CAPTURE_TOKEN: token,
                AGENT_INSIGHT_OTLP_TRACES_URL: 'http://127.0.0.1:' + port + '/v1/traces',
                AGENT_INSIGHT_XIAOO_MODEL: model?.[2] },
            });
            const stop = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
            abort.addEventListener('abort', stop, { once: true });
            child.once('error', reject);
            child.once('close', code => {
              abort.removeEventListener('abort', stop);
              if (code === 0) resolve();
              else reject(new Error('xiaoO failed'));
            });
          });
          for (let i = 0; i < 15 && !captured; i++) await delay(200, undefined, { signal: abort });
          if (!captured) throw missingTrace();
          if (input.skillExecution) verifySkill(captured.trace, input.skillExecution);
          return captured;
        };
        return await runNativeTrial(runtime, input, {
          harness: harborHarness.xiaoo, harnessEnv: input.skillExecution ? { XIAOO_CONFIG: xiaoOConfig() } : undefined,
          options: { device_agent: 'xiaoo' }, binary, model: input.model,
        }, run, active);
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
