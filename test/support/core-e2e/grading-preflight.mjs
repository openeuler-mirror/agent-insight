// Run under tsx with the same isolated environment as the API, before its background pull.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { verifierBundle } from '../../../extensions/evaluation/benchmarks/harbor/verifier-code.ts';
import { createVerifierRuntime, resolveVerifierImage } from '../../../extensions/evaluation/benchmarks/harbor/verifier-runtime.ts';
import { gradingErrors } from './ci-failure-summary.mjs';

const run = promisify(execFile);
const env = process.env;
let failure = 'VERIFIER_DOCKER_UNAVAILABLE';
try {
  const bundlePath = process.argv[2];
  if (!bundlePath) await run('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 10_000 });
  failure = 'VERIFIER_PYTHON_UNAVAILABLE';
  await run(env.EVALUATION_HARBOR_PYTHON || 'python3', ['-IB', '-c', 'from harbor.trial.trial import Trial'],
    { timeout: 20_000, env: { ...env, LITELLM_LOCAL_MODEL_COST_MAP: 'True' } });
  if (bundlePath) {
    failure = 'VERIFIER_CHECK_FAILED';
    const bundle = await verifierBundle();
    await writeFile(bundlePath, bundle, { flag: 'wx', mode: 0o400 });
    console.log('sha256:' + createHash('sha256').update(bundle).digest('hex'));
  } else {
    failure = 'VERIFIER_IMAGE_INVALID';
    const image = resolveVerifierImage(env.EVALUATION_HARBOR_VERIFIER_IMAGE);
    const pull = (env.EVALUATION_HARBOR_VERIFIER_PULL_POLICY || 'missing') === 'missing' && image.includes('/');
    console.log(await createVerifierRuntime(image, pull).warmup());
  }
} catch (error) {
  if (failure === 'VERIFIER_DOCKER_UNAVAILABLE' && error.code === 'ENOENT') failure = 'VERIFIER_DOCKER_CLI_MISSING';
  console.log(gradingErrors.has(error.definition?.code) ? error.definition.code : failure);
  process.exitCode = 1;
}
