import type { ArtifactStore } from '../../foundation/storage/interfaces/artifacts/store';
import type { RunEvaluatorSkillTool } from '../interfaces/internal/trajectory-custom-evaluators';
import { trajectoryError } from '../validation/trajectory-evaluation-input';
import { boundedBenchmarkBytes } from './benchmark-evaluator-http';
import { evaluatorSkillRunnerPath, maxSkillOutputBytes, maxSkillRequestBytes, validSkillRunnerToken,
  type EvaluatorSkillRun } from '../interfaces/evaluator-skill-runner';
import { evaluatorSkillRun, invalidSkillToolInput, parseEvaluatorSkillFiles, safeSkillPath } from '../validation/evaluator-skill-input';
import { runEvaluatorSkillInDocker } from './evaluator-skill-sandbox';

function remoteSkillRunner(origin: string, token: string) {
  const endpoint = new URL(evaluatorSkillRunnerPath, origin);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || !validSkillRunnerToken(token)) {
    throw new Error('Invalid EVALUATION_SKILL_RUNNER_URL or EVALUATION_SKILL_RUNNER_TOKEN.');
  }
  return async (request: EvaluatorSkillRun, signal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(50_000);
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(request), redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Skill runner rejected the request.');
    }
    return (await boundedBenchmarkBytes(response, maxSkillOutputBytes)).toString('utf8');
  };
}

export function createEvaluatorSkillTool(artifacts: ArtifactStore, config?: { url?: string; token?: string; requireRemote?: boolean }): RunEvaluatorSkillTool {
  const run = config?.url ? remoteSkillRunner(config.url, config.token ?? '') : runEvaluatorSkillInDocker;
  return async (context, bundle, operation, path, input) => {
    context.signal?.throwIfAborted();
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of await artifacts.read(context, bundle)) {
      context.signal?.throwIfAborted();
      size += chunk.byteLength;
      if (size > maxSkillRequestBytes) throw invalidSkillToolInput();
      parts.push(Buffer.from(chunk));
    }
    const files = parseEvaluatorSkillFiles(JSON.parse(Buffer.concat(parts).toString('utf8')));
    if (operation === 'read' && path === '.') return files.map(file => file.path).join('\n').slice(0, maxSkillOutputBytes);
    const entry = files.find(file => file.path === path);
    if (!safeSkillPath(path) || !entry) throw invalidSkillToolInput();
    if (operation === 'read') {
      const bytes = Buffer.from(entry.bytes, 'base64');
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes).slice(0, maxSkillOutputBytes);
      } catch {
        return 'Binary file available to bundled scripts.';
      }
    }
    const request = evaluatorSkillRun({ files, path, input });
    if (config?.requireRemote && !config.url) {
      throw trajectoryError('TRAJECTORY_SKILL_TOOL_UNAVAILABLE', 'unavailable', '评估器请求了不可用的 Skill 文件或操作。');
    }
    try {
      return await run(request, context.signal);
    } catch {
      context.signal?.throwIfAborted();
      throw trajectoryError('TRAJECTORY_SKILL_SCRIPT_FAILED', 'upstream-failure', '评估器 Skill 脚本执行失败，请检查脚本和隔离运行环境。');
    }
  };
}
