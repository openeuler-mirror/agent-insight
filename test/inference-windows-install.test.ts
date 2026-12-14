import test, { describe, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { GET as setup } from '@/app/api/ingest/setup/route';
import { GET as autoSetup } from '@/app/api/ingest/setup/auto/route';
import { INFERENCE_PROXY_WINDOWS_SETUP_BLOCK as block } from '@/app/api/ingest/setup/inference-proxy-setup';
import { buildInferenceRuntimeRelease, WINDOWS_INFERENCE_COMPONENTS as names } from '@/app/api/ingest/setup/inference-runtime-release';

const root = path.resolve('runs', `windows-install-${Date.now()}`);
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
let sequence = 0;

test('release API describes exact component bytes and rejects stale component hashes', async () => {
    const response = await setup(new Request('http://localhost/api/setup?component=inference-runtime-manifest.json'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const release = await response.json();
    assert.deepEqual(release, await buildInferenceRuntimeRelease());
    for (const component of release.components) {
        const valid = await setup(new Request(`http://localhost/api/setup?component=${component.name}&sha256=${component.sha256}`));
        assert.equal(valid.status, 200);
        assert.deepEqual(Buffer.from(await valid.arrayBuffer()), fs.readFileSync(path.resolve('scripts', component.name)));
        const stale = await setup(new Request(`http://localhost/api/setup?component=${component.name}&sha256=${'0'.repeat(64)}`));
        assert.equal(stale.status, 409);
    }
});

test('both generated Windows installers include the same optional block after collector credentials', async () => {
    const normal = await (await setup(new Request('http://localhost/api/setup?yes=1&nokey=1&frameworks=opencode,qoder', { headers: { 'x-platform': 'windows' } }))).text();
    const auto = await (await autoSetup(new Request('http://localhost/api/setup/auto?apiKey=test-key&host=localhost:3000&frameworks=opencode,qoder', { headers: { 'x-platform': 'windows' } }))).text();
    for (const script of [normal, auto]) {
        assert.equal(script.split(block).length, 2);
        assert.ok(script.indexOf(block) > script.indexOf('Add-Content'));
        assert.ok(script.includes('model-proxy.ps1'));
        const configWrites = script.split(/\r?\n/).filter(line => /(?:Set|Add)-Content/.test(line) && line.includes('$AGENT_INSIGHT_CONFIG_FILE'));
        assert.ok(configWrites.length > 0);
        for (const line of configWrites) assert.match(line, /-Encoding UTF8/, 'PowerShell 5.1 must preserve Chinese collector paths');
    }
    assert.ok(block.includes('$env:AGENT_INSIGHT_HOME'));
    assert.equal(block.includes('$skillInsightDir'), false, 'normal and auto installers must share the initialized home variable');
});

type Fault = 'download' | 'checksum' | 'js-syntax' | 'ps-syntax' | 'prepare' | 'metadata';
for (const [engine, exe] of [
    ['PowerShell 5.1', path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')],
    ['PowerShell 7', process.env.PWSH_TEST_EXE || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell/7/pwsh.exe')],
]) {
    describe(engine, { skip: process.platform !== 'win32' || !fs.existsSync(exe) }, () => {
        async function fixture(t: TestContext, fault?: Fault) {
            const dir = path.join(root, String(++sequence));
            const home = path.join(dir, '安装 中文 [space]');
            const project = path.join(dir, 'project with spaces');
            fs.mkdirSync(project, { recursive: true }); fs.mkdirSync(home);
            const source = new Map<string, Buffer>(names.map(name => [name, fs.readFileSync(path.resolve('scripts', name))]));
            if (fault === 'js-syntax') source.set('inference_gateway.mjs', Buffer.from('export const = ;'));
            if (fault === 'ps-syntax') source.set('model-proxy.ps1', Buffer.from('if ( {'));
            if (fault === 'prepare') source.set('inference_proxy.mjs', Buffer.from('throw new Error("fixture prepare failure");'));
            const release = await buildInferenceRuntimeRelease(async name => source.get(name)!);
            const requested: string[] = [];
            const server = http.createServer((req, res) => {
                const url = new URL(req.url!, 'http://localhost');
                const component = url.searchParams.get('component') || '';
                requested.push(component);
                if (component === 'inference-runtime-manifest.json') {
                    res.setHeader('content-type', 'application/json; charset=utf-8');
                    res.end(JSON.stringify(fault === 'metadata' ? { ...release, components: [{ name: '../escape' }] } : release));
                    return;
                }
                if (!names.includes(component as typeof names[number]) || (fault === 'download' && component === 'inference_config.mjs')) { res.writeHead(503); res.end('fixture unavailable'); return; }
                const data = source.get(component)!;
                res.setHeader('content-type', 'application/octet-stream');
                res.end(fault === 'checksum' && component === 'inference_config.mjs' ? Buffer.concat([data, Buffer.from('\nchanged')]) : data);
            });
            t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
            server.listen(0, '127.0.0.1'); await once(server, 'listening');
            const address = server.address(); assert.ok(address && typeof address === 'object');
            const port = address.port;
            const modelFiles = ['opencode.jsonc', 'qoder-settings.json'].map(name => path.join(project, name));
            for (const file of modelFiles) fs.writeFileSync(file, '{"model":"untouched","baseURL":"https://model.example.test/v1"}');
            async function run(options: { skip?: boolean; noNode?: boolean; lockManifest?: boolean } = {}) {
                const script = path.join(dir, `install-${Date.now()}.ps1`);
                const lock = options.lockManifest ? `$pointerLock = [IO.File]::Open(${literal(path.join(home, 'inference-runtime.json'))}, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)` : '';
                const text = `$ProgressPreference='SilentlyContinue'\n$INSTALL_OPENCODE=${options.skip ? '$false' : '$true'}\n$INSTALL_QODER=${options.skip ? '$false' : '$true'}\n$AGENT_INSIGHT_BASE_URL='http://127.0.0.1:${port}'\n${lock}\ntry {\n${block}\nWrite-Output 'COLLECTOR_CONTINUED'\n} finally { ${options.lockManifest ? '$pointerLock.Dispose()' : ''} }\nexit 0`;
                fs.writeFileSync(script, '\uFEFF' + text);
                const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
                    cwd: project, windowsHide: true, timeout: 30000, env: { ...process.env, PATH: options.noNode ? '' : process.env.PATH, AGENT_INSIGHT_HOME: home, HOME: dir, AGENT_INSIGHT_API_KEY: 'fixture-only' },
                });
                let stdout = '', stderr = '';
                child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
                child.stdout.on('data', value => { stdout += value; }); child.stderr.on('data', value => { stderr += value; });
                const [status] = await once(child, 'close');
                assert.equal(status, 0, stderr);
                assert.match(stdout, /COLLECTOR_CONTINUED/);
                for (const file of modelFiles) assert.equal(fs.readFileSync(file, 'utf8'), '{"model":"untouched","baseURL":"https://model.example.test/v1"}');
                const versions = path.join(home, 'inference-versions');
                if (fs.existsSync(versions)) assert.deepEqual(fs.readdirSync(versions).filter(name => name.startsWith('.staging-')), []);
                return { stdout, stderr };
            }
            function oldRuntime() {
                const old = path.join(home, 'inference-versions/previous'); fs.mkdirSync(old, { recursive: true });
                for (const name of names) fs.copyFileSync(path.resolve('scripts', name), path.join(old, name));
                fs.writeFileSync(path.join(home, 'inference-runtime.json'), JSON.stringify({ version: 1, release: 'previous', nodePath: process.execPath }));
                const oldLocator = fs.readFileSync(path.resolve('scripts/inference_runtime.mjs'), 'utf8').replace(/^(#![^\n]*\n)/, '$1// previous locator\n');
                fs.writeFileSync(path.join(home, 'inference_runtime.mjs'), oldLocator);
                fs.writeFileSync(path.join(home, 'model-proxy.ps1'), '# previous entry\n' + fs.readFileSync(path.resolve('scripts/model-proxy.ps1'), 'utf8'));
                return Object.fromEntries(['inference-runtime.json', 'inference_runtime.mjs', 'model-proxy.ps1'].map(name => [name, fs.readFileSync(path.join(home, name))]));
            }
            function preserved(before: Record<string, Buffer>) {
                for (const [name, bytes] of Object.entries(before)) assert.deepEqual(fs.readFileSync(path.join(home, name)), bytes, name);
                assert.equal(read(path.join(home, 'inference-runtime.json')).release, 'previous');
                assert.equal(fs.existsSync(path.join(home, 'inference-versions/previous/inference_proxy.mjs')), true);
                const usable = spawnSync(process.execPath, [path.join(home, 'inference_runtime.mjs'), 'resolve', home], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
                assert.ifError(usable.error); assert.equal(usable.status, 0, usable.stderr);
                assert.equal(JSON.parse(usable.stdout).release, 'previous');
            }
            return { home, release, requested, run, oldRuntime, preserved };
        }

        test('downloads and publishes without enrollment; reinstall preserves enabled state and reuses immutable release', { timeout: 30000 }, async t => {
            const f = await fixture(t); const result = await f.run();
            assert.match(result.stdout, /Model URLs were not changed/);
            assert.match(result.stdout, /model-proxy.ps1/);
            assert.deepEqual(f.requested, ['inference-runtime-manifest.json', ...names]);
            const pointer = read(path.join(f.home, 'inference-runtime.json'));
            assert.equal(pointer.release, f.release.release);
            for (const component of names) assert.deepEqual(fs.readFileSync(path.join(f.home, 'inference-versions', pointer.release, component)), fs.readFileSync(path.resolve('scripts', component)));
            assert.equal(fs.existsSync(path.join(f.home, 'inference-proxy/runtime.json')), false);
            assert.equal(fs.existsSync(path.join(f.home, 'inference-proxy')), false, 'prepare must use its isolated home');
            const state = path.join(f.home, 'inference-proxy'); fs.mkdirSync(state);
            const sentinels = { 'installation.json': '{"enabled":false,"explicitEnabled":true,"agents":["opencode"]}', 'runtime.json': '{"pid":12345,"origin":"http://127.0.0.1:1"}' };
            for (const [name, bytes] of Object.entries(sentinels)) fs.writeFileSync(path.join(state, name), bytes);
            assert.match((await f.run()).stdout, /Model URLs were not changed/);
            for (const [name, bytes] of Object.entries(sentinels)) assert.equal(fs.readFileSync(path.join(state, name), 'utf8'), bytes);
            assert.equal(read(path.join(f.home, 'inference-runtime.json')).release, pointer.release);
        });
        for (const fault of ['download', 'checksum', 'js-syntax', 'ps-syntax', 'prepare', 'metadata'] as const) {
            test(`${fault} failure keeps old manifest and stable entry bytes; collectors continue`, { timeout: 30000 }, async t => {
                const f = await fixture(t, fault); const before = f.oldRuntime();
                const result = await f.run();
                assert.match(result.stdout + result.stderr, /Optional inference runtime unavailable/);
                assert.deepEqual(f.requested, fault === 'metadata' ? ['inference-runtime-manifest.json']
                    : fault === 'download' || fault === 'checksum' ? ['inference-runtime-manifest.json', ...names.slice(0, 2)]
                    : ['inference-runtime-manifest.json', ...names]);
                if (fault === 'js-syntax' || fault === 'ps-syntax') assert.match(result.stdout + result.stderr, /syntax/);
                if (fault === 'prepare') assert.match(result.stdout + result.stderr, /preparation failed/);
                f.preserved(before);
            });
        }
        test('locked manifest fails publication and rolls back stable entries', { timeout: 30000 }, async t => {
            const f = await fixture(t); const before = f.oldRuntime();
            const result = await f.run({ lockManifest: true });
            assert.match(result.stdout + result.stderr, /Optional inference runtime unavailable/);
            f.preserved(before);
            assert.equal(fs.existsSync(path.join(f.home, 'inference-versions', f.release.release)), true, 'publication reached the manifest switch before rollback');
            assert.equal(fs.existsSync(path.join(f.home, 'inference-install.lock')), false);
        });
        test('missing Node and unrelated framework selections do not download or change runtime', async t => {
            const f = await fixture(t); const before = f.oldRuntime();
            await f.run({ skip: true }); assert.deepEqual(f.requested, []);
            assert.match((await f.run({ noNode: true })).stdout, /Optional inference runtime unavailable/);
            assert.deepEqual(f.requested, []); f.preserved(before);
        });
        test('first-install prepare failure publishes no stable entry or manifest', async t => {
            const f = await fixture(t, 'prepare');
            assert.match((await f.run()).stdout + '', /Optional inference runtime unavailable/);
            for (const name of ['inference-runtime.json', 'inference_runtime.mjs', 'model-proxy.ps1', 'inference-proxy']) {
                assert.equal(fs.existsSync(path.join(f.home, name)), false, name);
            }
        });
        test('a concurrent publication lock is not removed or overwritten', async t => {
            const f = await fixture(t); const before = f.oldRuntime();
            const lock = path.join(f.home, 'inference-install.lock'); fs.writeFileSync(lock, 'another-installer');
            const result = await f.run(); assert.match(result.stdout + result.stderr, /Optional inference runtime unavailable/);
            f.preserved(before); assert.equal(fs.readFileSync(lock, 'utf8'), 'another-installer');
        });
        test('both complete generated Windows scripts parse successfully', async () => {
            const scripts = [
                await (await setup(new Request('http://localhost/api/setup?yes=1&nokey=1&frameworks=opencode,qoder', { headers: { 'x-platform': 'windows' } }))).text(),
                await (await autoSetup(new Request('http://localhost/api/setup/auto?apiKey=test-key&host=localhost:3000&frameworks=opencode,qoder', { headers: { 'x-platform': 'windows' } }))).text(),
            ];
            const directory = path.join(root, `parse-${++sequence}`); fs.mkdirSync(directory, { recursive: true });
            for (let index = 0; index < scripts.length; index++) {
                const file = path.join(directory, `${index}.ps1`); fs.writeFileSync(file, '\uFEFF' + scripts[index].replace(/^\uFEFF/, ''));
                const source = `$e=$null;$t=$null;[System.Management.Automation.Language.Parser]::ParseFile(${literal(file)},[ref]$t,[ref]$e)|Out-Null;if($e.Count){$e|ForEach-Object{[Console]::Error.WriteLine($_.Message)};exit 1}`;
                const parsed = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 10000, windowsHide: true });
                assert.ifError(parsed.error); assert.equal(parsed.status, 0, parsed.stderr);
            }
        });
    });
}
