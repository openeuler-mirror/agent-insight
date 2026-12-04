import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const WINDOWS_INFERENCE_COMPONENTS = [
    'inference_proxy.mjs', 'inference_config.mjs', 'inference_gateway.mjs',
    'inference_runtime.mjs', 'model-proxy.ps1',
] as const;

export async function buildInferenceRuntimeRelease(
    load: (name: string) => Promise<Buffer> = name => readFile(path.join(process.cwd(), 'scripts', name)),
) {
    const components = await Promise.all(WINDOWS_INFERENCE_COMPONENTS.map(async name => {
        const data = await load(name);
        return { name, sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length };
    }));
    const digest = createHash('sha256').update(JSON.stringify(components)).digest('hex');
    return { version: 1, release: `release-${digest.slice(0, 24)}`, components };
}
