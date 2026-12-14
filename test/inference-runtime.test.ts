import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { loadInferenceProxy } from '../scripts/opencode_plugin_otel';

describe('Inference runtime selection', async () => {
const modulePath = '../scripts/inference_runtime.mjs';
const { resolveInferenceRuntime, publishInferenceRuntime } = await import(modulePath);
const root = path.resolve('runs', `runtime-${Date.now()}`);
fs.mkdirSync(root, { recursive: true });
let sequence = 0;
function fixture() {
    const home = path.join(root, `${++sequence} 中文 空格`);
    fs.mkdirSync(home, { recursive: true });
    return home;
}
function release(home: string, name = 'release-001') {
    const directory = path.join(home, 'inference-versions', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'inference_proxy.mjs'), `export const release = ${JSON.stringify(name)};\nif (process.argv[2]) { console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()})); if(process.argv[2]==='sync')process.exitCode=7; }\n`);
    for (const file of ['inference_config.mjs', 'inference_gateway.mjs']) fs.writeFileSync(path.join(directory, file), 'export {};\n');
    return directory;
}
function manifest(home: string, value: unknown) {
    fs.writeFileSync(path.join(home, 'inference-runtime.json'), JSON.stringify(value));
}
function locator(home: string) {
    fs.copyFileSync(path.resolve('scripts/inference_runtime.mjs'), path.join(home, 'inference_runtime.mjs'));
}

test('manifest publication selects a complete version without requiring the Unix directory', async () => {
    const home = fixture();
    const directory = release(home);
    locator(home);
    const runtime = publishInferenceRuntime(home, { release: 'release-001', nodePath: process.execPath });
    assert.equal(runtime.source, 'manifest');
    assert.equal(runtime.directory, fs.realpathSync(directory));
    assert.equal(runtime.nodePath, process.execPath);
    assert.equal(fs.existsSync(path.join(home, 'inference-runtime')), false);
    assert.equal((await loadInferenceProxy(home)).release, 'release-001');
});

test('legacy directory works both with the locator and for pre-locator plugins', async () => {
    const home = fixture();
    const directory = path.join(home, 'inference-runtime');
    fs.mkdirSync(directory);
    for (const file of ['inference_proxy.mjs', 'inference_config.mjs', 'inference_gateway.mjs']) fs.writeFileSync(path.join(directory, file), 'export const legacy = true;\n');
    assert.equal(resolveInferenceRuntime(home).source, 'legacy');
    assert.equal((await loadInferenceProxy(home)).legacy, true);
    locator(home);
    assert.equal((await loadInferenceProxy(home)).legacy, true);
    fs.writeFileSync(path.join(directory, 'node-path'), path.join(home, 'removed-node') + '\n');
    assert.equal(resolveInferenceRuntime(home).nodePath, process.execPath);
});

test('legacy Unix-style directory link may point outside the insight home', () => {
    const home = fixture();
    const external = release(fixture());
    fs.symlinkSync(external, path.join(home, 'inference-runtime'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(resolveInferenceRuntime(home).source, 'legacy');
    assert.equal(fs.realpathSync(resolveInferenceRuntime(home).directory), fs.realpathSync(external));
});

test('manifest wins over a legacy directory and plugin resolves each publication afresh', async () => {
    const home = fixture();
    const old = release(home);
    fs.symlinkSync(old, path.join(home, 'inference-runtime'), process.platform === 'win32' ? 'junction' : 'dir');
    locator(home);
    release(home, 'release-002');
    publishInferenceRuntime(home, { release: 'release-001', nodePath: process.execPath });
    assert.equal((await loadInferenceProxy(home)).release, 'release-001');
    publishInferenceRuntime(home, { release: 'release-002', nodePath: process.execPath });
    assert.equal((await loadInferenceProxy(home)).release, 'release-002');
    assert.equal(fs.realpathSync(path.join(home, 'inference-runtime')), fs.realpathSync(old));
});

test('failed validation leaves the prior publication byte-for-byte intact', () => {
    const home = fixture();
    release(home);
    publishInferenceRuntime(home, { release: 'release-001', nodePath: process.execPath });
    const before = fs.readFileSync(path.join(home, 'inference-runtime.json'));
    fs.mkdirSync(path.join(home, 'inference-versions/incomplete'));
    assert.throws(() => publishInferenceRuntime(home, { release: 'incomplete', nodePath: process.execPath }));
    assert.deepEqual(fs.readFileSync(path.join(home, 'inference-runtime.json')), before);
    assert.equal(resolveInferenceRuntime(home).release, 'release-001');
});

test('malformed or unsupported manifest fails instead of falling back to Unix', async () => {
    const home = fixture();
    const old = release(home);
    fs.symlinkSync(old, path.join(home, 'inference-runtime'), process.platform === 'win32' ? 'junction' : 'dir');
    locator(home);
    const invalid = [null, { version: 2, release: 'release-001', nodePath: process.execPath },
        { version: 1, release: '../escape', nodePath: process.execPath },
        { version: 1, release: 'release-001', nodePath: './node' },
        { version: 1, release: 'release-001', nodePath: path.join(home, 'missing-node.exe') }];
    for (const value of invalid) {
        manifest(home, value);
        assert.throws(() => resolveInferenceRuntime(home));
        await assert.rejects(loadInferenceProxy(home));
    }
    fs.writeFileSync(path.join(home, 'inference-runtime.json'), '{broken');
    assert.throws(() => resolveInferenceRuntime(home), /Invalid inference runtime manifest/);
    await assert.rejects(loadInferenceProxy(home));
});

test('manifest without its locator cannot silently load the old plugin runtime', async () => {
    const home = fixture();
    const old = release(home);
    fs.symlinkSync(old, path.join(home, 'inference-runtime'), process.platform === 'win32' ? 'junction' : 'dir');
    publishInferenceRuntime(home, { release: 'release-001', nodePath: process.execPath });
    await assert.rejects(loadInferenceProxy(home), /locator is missing/);
});

test('versioned releases cannot escape through a directory junction', () => {
    const home = fixture();
    const external = release(fixture());
    fs.mkdirSync(path.join(home, 'inference-versions'));
    fs.symlinkSync(external, path.join(home, 'inference-versions/escape'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => publishInferenceRuntime(home, { release: 'escape', nodePath: process.execPath }), /escapes/);
    assert.equal(fs.existsSync(path.join(home, 'inference-runtime.json')), false);
});

test('UTF-8 BOM manifest is accepted without changing its source', () => {
    const home = fixture(); release(home);
    const bytes = '\uFEFF' + JSON.stringify({ version: 1, release: 'release-001', nodePath: process.execPath });
    fs.writeFileSync(path.join(home, 'inference-runtime.json'), bytes);
    assert.equal(resolveInferenceRuntime(home).release, 'release-001');
    assert.equal(fs.readFileSync(path.join(home, 'inference-runtime.json'), 'utf8'), bytes);
});

test('CLI forwards argument boundaries, working directory and exit status on native Windows', () => {
    const home = fixture(); release(home);
    publishInferenceRuntime(home, { release: 'release-001', nodePath: process.execPath });
    const entry = path.resolve('scripts/inference_runtime.mjs');
    const args = ['qoder', '--config-dir', '中文 folder', '--settings', '{"label":"a b"}'];
    const result = spawnSync(process.execPath, [entry, 'run', home, 'status', ...args], { cwd: home, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    const value = JSON.parse(result.stdout);
    assert.deepEqual(value.args, ['status', home, ...args]);
    assert.equal(fs.realpathSync(value.cwd), fs.realpathSync(home));
    const failed = spawnSync(process.execPath, [entry, 'run', home, 'sync'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(failed.status, 7);
});

test('encoded launch rejects invalid payloads before invoking a runtime command', () => {
    const home = fixture(); release(home);
    publishInferenceRuntime(home, { release: 'release-001', nodePath: process.execPath });
    for (const payload of ['not-base64!', Buffer.from('{}').toString('base64'), Buffer.from('["status",1]').toString('base64')]) {
        const result = spawnSync(process.execPath, [path.resolve('scripts/inference_runtime.mjs'), 'run-encoded', home, payload], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
        assert.ifError(result.error);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
    }
});

test('manifest-selected real proxy configures and starts its versioned gateway on Windows', { timeout: 20000 }, async t => {
    const home = fixture();
    const directory = release(home);
    for (const component of ['inference_proxy.mjs', 'inference_config.mjs', 'inference_gateway.mjs']) {
        fs.copyFileSync(path.resolve('scripts', component), path.join(directory, component));
    }
    locator(home);
    publishInferenceRuntime(home, { release: 'release-001', nodePath: process.execPath });
    const upstream = http.createServer((req, res) => {
        req.resume(); res.writeHead(200, { 'content-type': 'application/json', 'X-Request-Id': 'versioned-service-id' });
        res.end('{"id":"versioned-response"}');
    });
    t.after(() => new Promise<void>(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections(); }));
    upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
    const address = upstream.address();
    assert.ok(address && typeof address === 'object');
    const file = path.join(home, 'opencode.json');
    const original = JSON.stringify({ provider: { mock: { npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${address.port}/v1` } } } });
    fs.writeFileSync(file, original);
    t.after(async () => {
        const runtimeFile = path.join(home, 'inference-proxy/runtime.json');
        if (!fs.existsSync(runtimeFile)) return;
        const runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
        assert.equal(runtime.runtimePath, path.join(directory, 'inference_proxy.mjs'));
        const response = await fetch(runtime.origin + '/_agent_insight/stop', { method: 'POST', headers: { 'x-agent-insight-control': runtime.token }, signal: AbortSignal.timeout(2000) });
        await response.text();
        for (let attempt = 0; attempt < 80; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 25));
            try { await fetch(runtime.origin + '/_agent_insight/health', { signal: AbortSignal.timeout(500) }); }
            catch { return; }
        }
        throw new Error('Versioned fixture daemon did not stop');
    });
    const api = await loadInferenceProxy(home);
    const options = { insightDir: home, homeDir: home, cwd: home, agents: ['opencode'], files: [{ agent: 'opencode', file }],
        env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP,
            HOME: home, USERPROFILE: home, OPENCODE_DISABLE_PROJECT_CONFIG: 'true', AGENT_INSIGHT_API_KEY: 'test-only' } };
    const result = await api.installProxy(options);
    assert.equal(result.managed.length, 1);
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    const response = await fetch(config.provider.mock.options.baseURL + '/chat/completions', { method: 'POST', body: '{}' });
    assert.equal(response.status, 200); await response.text();
    assert.equal(response.headers.get('x-agent-insight-upstream-request-id'), 'versioned-service-id');
    assert.equal(fs.readFileSync(result.backups[0].original, 'utf8'), original);
    assert.equal(fs.existsSync(path.join(home, 'inference-runtime')), false);
});
});
