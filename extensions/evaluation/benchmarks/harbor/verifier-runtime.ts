import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { checkVerifier } from './verifier-code';

const execute = promisify(execFile);
const releases = JSON.parse(readFileSync(new URL('./verifier-runtime.json', import.meta.url), 'utf8'));
const version = Object.keys(releases).at(-1);

function defaultRepository(): string {
  try {
    const { repository } = JSON.parse(readFileSync(new URL('./verifier-image.json', import.meta.url), 'utf8'));
    if (typeof repository === 'string' && /^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9._-]+)+$/.test(repository)) {
      return repository;
    }
  } catch {
    // Report a broken default through the grading readiness check, keeping the API available.
  }
  return '';
}

export function resolveVerifierImage(configured?: string, arch = process.arch) {
  const image = configured?.trim() || defaultRepository();
  const tag = `${version}-${arch === 'x64' ? 'amd64' : arch}`;
  const slash = image.lastIndexOf('/');
  // Preserve local names and explicit pins. A registry port precedes the final slash.
  if (slash < 0 || image.includes('@') || image.lastIndexOf(':') > slash) return image;
  return `${image}:${tag}`;
}

function unavailable(code: string, safeMessage: string) {
  return new ApplicationError({ code, category: 'unavailable', safeMessage, retryable: true });
}

async function inspect(image: string) {
  try {
    const { stdout } = await execute('docker', ['image', 'inspect', '--format={{.Id}}', image], { timeout: 10_000 });
    if (/^sha256:[a-f0-9]{64}$/.test(stdout.trim())) return stdout.trim();
  } catch (error) {
    if (/no such (image|object)/i.test((error as { stderr?: string }).stderr ?? '')) return undefined;
  }
  throw unavailable('VERIFIER_DOCKER_UNAVAILABLE', 'The API cannot inspect the grading image. Check Docker and socket permissions.');
}

async function pull(image: string) {
  try {
    await execute('docker', ['pull', '--quiet', image], { timeout: 150_000, killSignal: 'SIGKILL' });
  } catch {
    throw unavailable('VERIFIER_PULL_FAILED', 'Could not pull the grading image. Check the image tag, registry access and network, then retry.');
  }
}

// The API uses a single deployment image. Never take a registry or tag from a task.
export function createVerifierRuntime(image: string, allowPull: boolean) {
  let loading: Promise<string> | undefined;
  let checking: Promise<string> | undefined;
  let verified: string | undefined;

  async function ensureImage() {
    if (!image || image.startsWith('-') || /\s/.test(image)) {
      throw unavailable('VERIFIER_IMAGE_INVALID', 'Configure a valid grading image on the server.');
    }
    const local = await inspect(image);
    if (local) return local;
    verified = undefined;
    if (allowPull) {
      await pull(image);
      const downloaded = await inspect(image);
      if (downloaded) return downloaded;
    }
    throw unavailable('VERIFIER_IMAGE_MISSING', 'Load the grading runtime image into the deployment Docker and retry.');
  }

  function warmup() {
    return loading ??= ensureImage().finally(() => { loading = undefined; });
  }

  async function verify() {
    const id = await warmup();
    if (verified !== id) {
      try {
        // Check and run the same immutable local image even if a tag is moved.
        await checkVerifier(id);
      } catch {
        throw unavailable('VERIFIER_CHECK_FAILED', 'Grading self-test failed. Check architecture, OpenCode, read-only mounts and seccomp.');
      }
      verified = id;
    }
    return id;
  }

  function prepare() {
    return checking ??= verify().finally(() => { checking = undefined; });
  }

  return { warmup, prepare };
}
