import { ApplicationError } from '../../../packages/core/foundation/common/errors/runtime';
import type { ErrorDefinition } from '../../../packages/core/foundation/common/errors/error-code';
import { judgeCustomTrajectory } from '../../../packages/core/evaluation/application/trajectory-custom-evaluators';
import { openCodeJudge } from './opencode-judge';
// Trusted entry point embedded in the verifier image. No network or platform credentials.
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { createBuiltinEvaluatorRegistry } from './index';
import { pinnedCustomEvaluator } from '../../../packages/core/evaluation/application/experiment-custom-evaluators';
import { evaluateWithSettings } from '../../../packages/core/evaluation/application/evaluator-attempts';
import type { GradingItem } from '../../../packages/core/evaluation/interfaces/internal/grading-sandbox';
import type { RunEvaluatorSkillTool } from '../../../packages/core/evaluation/interfaces/internal/trajectory-custom-evaluators';
import { evaluatorSkillRun, parseEvaluatorSkillFiles, safeSkillPath, skillInterpreters } from '../../../packages/core/evaluation/validation/evaluator-skill-input';
import { maxSkillOutputBytes } from '../../../packages/core/evaluation/interfaces/evaluator-skill-runner';

const lines = createInterface({ input: process.stdin });
const waiting = new Map<number, (answer: { value?: unknown; failed?: boolean; definition?: ErrorDefinition }) => void>();
let sequence = 0;
function send(value: unknown) { process.stdout.write(JSON.stringify(value) + '\n'); }

function request<T>(index: number, method: string, ...args: unknown[]): Promise<T> {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    waiting.set(id, response => {
      if (response.failed) reject(response.definition ? new ApplicationError(response.definition) : new Error('Grading gateway refused request'));
      else resolve(response.value as T);
    });
    send({ id, index, method, args });
  });
}

async function script(files: ReturnType<typeof parseEvaluatorSkillFiles>, path: string, input: string, signal?: AbortSignal) {
  evaluatorSkillRun({ files, path, input });
  const dir = await mkdtemp('/tmp/skill-');
  try {
    for (const file of files) {
      const target = join(dir, 'bundle', file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(file.bytes, 'base64'), { flag: 'wx', mode: 0o400 });
    }
    await mkdir(join(dir, 'work'));
    return await new Promise<string>((resolve, reject) => {
      signal?.throwIfAborted();
      const child = spawn('python3', ['-I', '-B', '/app/skill_guard.py', skillInterpreters[extname(path)][1], path],
        { cwd: dir, env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let size = 0;
      let failed = false;
      const kill = () => {
        if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      };
      const terminate = () => { failed = true; kill(); };
      const timer = setTimeout(terminate, 30000);
      signal?.addEventListener('abort', terminate, { once: true });
      child.once('error', terminate);
      child.once('exit', kill);
      child.stdout.on('error', terminate);
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxSkillOutputBytes) terminate();
        else chunks.push(chunk);
      });
      child.once('close', code => {
        signal?.removeEventListener('abort', terminate);
        clearTimeout(timer);
        if (code || code === null || failed) reject(new Error('Skill script failed'));
        else resolve(Buffer.concat(chunks).toString('utf8'));
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

function skillTool(index: number): RunEvaluatorSkillTool {
  return async (ctx, bundle, operation, path, input) => {
    const files = parseEvaluatorSkillFiles(await request(index, 'bundle', bundle.digest));
    if (operation === 'read' && path === '.') return files.map(file => file.path).join('\n').slice(0, maxSkillOutputBytes);
    const file = files.find(item => item.path === path);
    if (!safeSkillPath(path) || !file) throw new Error('Invalid Skill file');
    if (operation === 'run') return script(files, path, input, ctx.signal);
    return Buffer.from(file.bytes, 'base64').toString('utf8').slice(0, maxSkillOutputBytes);
  };
}

async function grade(items: GradingItem[]) {
  const context = { projectId: 'verifier', workspaceId: 'verifier', requestId: 'verifier', principalId: 'verifier' };
  const results = [];
  for (const [index, item] of items.entries()) {
    const { ref, input, settings, defaults, custom, requiresTrace } = item;
    const startedAt = Date.now();
    try {
      if (item.recorded && custom) {
        const assessment = await judgeCustomTrajectory(context, custom, item.recorded,
          openCodeJudge(index, request),
          skillTool(index), 'recorded');
        const base = { caseId: input.caseId, evaluator: ref, rawAnalysis: { assessment }, gradingTime: { startedAt, endedAt: Date.now() } };
        results.push(assessment.score === null
          ? { ...base, status: 'unscored', reason: assessment.reason || 'Missing trajectory evidence' }
          : { ...base, status: 'scored', minimum: 0, maximum: 1, score: assessment.score });
        continue;
      }
      const registry = createBuiltinEvaluatorRegistry({
        judge: (_, query) => request(index, 'judge', query),
        search: (_, query) => request(index, 'search', query),
        readFaultEvents: (_, task, trace) => request(index, 'faults', task, trace),
        readSkill: (_, ...args) => request(index, 'skill', ...args),
        referencePointCache: {
          read: (_, ...args) => request(index, 'points', ...args),
          record: (_, ...args) => request(index, 'recordPoints', ...args),
        },
      }, entry => require('./' + entry + '/index.ts'));
      const evaluator = custom ? pinnedCustomEvaluator(custom, {
        resolve: async () => custom,
        judge: openCodeJudge(index, request),
        skillTool: skillTool(index),
      }, requiresTrace) : registry.get(ref);
      if (!evaluator || evaluator.key !== ref.key || evaluator.version !== ref.version) throw new Error('Invalid grader');
      const result = await evaluateWithSettings(context, evaluator, input, {
        read: (_, _evidence, cursor) => request(index, 'evidence', cursor),
        ...(!custom && ref.key === 'preset-team-checks' && {
          readTeam: () => request(index, 'teamEvidence'),
        }),
      }, settings, defaults);
      results.push({ ...result, gradingTime: { startedAt, endedAt: Date.now() } });
    } catch {
      results.push({ caseId: input.caseId, evaluator: ref, status: 'unscored', gradingTime: { startedAt, endedAt: Date.now() },
        failureCode: 'EXPERIMENT_EVALUATOR_FAILED', reason: 'The verifier could not complete this evaluator.' });
    }
  }
  send({ results });
  completed = true;
  lines.close();
  process.stdin.destroy();
}

let started = false;
let completed = false;
// A disconnected gateway cannot satisfy pending RPCs. Exit the disposable
// container even when an OpenCode server still holds its loopback port open.
lines.on('close', () => { if (!completed) process.exit(1); });
lines.on('line', line => {
  const message = JSON.parse(line);
  if (!started) {
    started = true;
    void grade(message.items).catch(() => process.exit(1));
  } else {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  }
});
