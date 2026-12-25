import { requireRootlessSkillDocker, runEvaluatorSkillInDocker } from '../../../../packages/core/evaluation/adapters/evaluator-skill-sandbox';
import { createEvaluatorSkillRunner } from '../controllers/evaluation/evaluator-skill-runner';
import { required } from './config';

async function main() {
  const server = createEvaluatorSkillRunner(required('EVALUATION_SKILL_RUNNER_TOKEN'), runEvaluatorSkillInDocker);
  await requireRootlessSkillDocker();
  server.listen(8095, '0.0.0.0');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { server.close(); server.closeAllConnections(); });
  }
}

void main().catch(error => {
  // Only startup checks run here. Never log a script payload or its output.
  console.error('Skill runner startup failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
