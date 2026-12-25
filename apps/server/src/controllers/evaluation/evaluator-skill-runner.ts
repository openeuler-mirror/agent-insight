import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { evaluatorSkillRunnerPath, maxSkillRequestBytes, validSkillRunnerToken,
  type EvaluatorSkillRun } from '../../../../../packages/core/evaluation/interfaces/evaluator-skill-runner';
import { evaluatorSkillRun } from '../../../../../packages/core/evaluation/validation/evaluator-skill-input';
import { json, readJsonBody } from '../../http/shared/project-request';

const digest = (value: string) => createHash('sha256').update(value).digest();

export function createEvaluatorSkillRunner(token: string, run: (request: EvaluatorSkillRun, signal: AbortSignal) => Promise<string>) {
  if (!validSkillRunnerToken(token)) throw new Error('Invalid EVALUATION_SKILL_RUNNER_TOKEN.');
  const credential = digest('Bearer ' + token);
  let active = 0;
  return createServer({ requestTimeout: 15_000 }, (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return json(res, 200, { status: 'ok' });
    if (req.method !== 'POST' || req.url !== evaluatorSkillRunnerPath) return json(res, 404, { error: 'SKILL_RUNNER_ROUTE_NOT_FOUND' });
    if (!timingSafeEqual(credential, digest(req.headers.authorization ?? ''))) {
      return json(res, 401, { error: 'SKILL_RUNNER_AUTH_REQUIRED' });
    }
    if (active >= 2) return json(res, 503, { error: 'SKILL_RUNNER_BUSY' });
    active++;
    const disconnected = new AbortController();
    res.once('close', () => disconnected.abort());
    void (async () => {
      const body = await readJsonBody(req, maxSkillRequestBytes, 'SKILL_RUNNER');
      const request = evaluatorSkillRun(body);
      const output = await run(request, AbortSignal.any([disconnected.signal, AbortSignal.timeout(40_000)]));
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(output);
      }
    })().catch(error => {
      if (res.destroyed) return;
      if (error instanceof ApplicationError) {
        json(res, httpStatusForError(error.definition.category), { error: error.definition.code });
      } else {
        json(res, 502, { error: 'SKILL_RUNNER_EXECUTION_FAILED' });
      }
    }).finally(() => { active--; });
  });
}
