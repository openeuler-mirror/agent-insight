import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';

const ps5 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const ps7 = process.env.PWSH_TEST_EXE || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell/7/pwsh.exe');
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const runRoot = path.resolve('runs', `powershell-${Date.now()}`);
let sequence = 0;

for (const [name, executable] of [['Windows PowerShell 5.1', ps5], ['PowerShell 7', ps7]]) {
    describe(name, { skip: process.platform !== 'win32' || !fs.existsSync(executable) }, () => {
        function fixture(options: { locator?: boolean; manifest?: boolean } = {}) {
            const dir = path.join(runRoot, `${++sequence}`);
            const home = path.join(dir, '安装 中文 [space]');
            const project = path.join(dir, '项目 中文 [project]');
            fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(project);
            const entry = path.join(home, 'model-proxy.ps1');
            fs.copyFileSync(path.resolve('scripts/model-proxy.ps1'), entry);
            if (options.locator !== false) fs.copyFileSync(path.resolve('scripts/inference_runtime.mjs'), path.join(home, 'inference_runtime.mjs'));
            const runtime = path.join(home, options.manifest === false ? 'inference-runtime' : 'inference-versions/release-001');
            fs.mkdirSync(runtime, { recursive: true });
            const marker = path.join(home, 'called.jsonl');
            fs.writeFileSync(path.join(runtime, 'inference_proxy.mjs'), `import fs from 'node:fs';\nconst value={args:process.argv.slice(2),cwd:process.cwd(),execPath:process.execPath}; fs.appendFileSync(${JSON.stringify(marker)},JSON.stringify(value)+'\\n'); console.log(JSON.stringify(value)); if(process.env.PROXY_FIXTURE_VOLUME==='1'){const n=Number(process.env.PROXY_FIXTURE_CHARS || 100000);process.stdout.write('中'.repeat(n));process.stderr.write('错'.repeat(n));} process.exitCode=Number(process.env.PROXY_FIXTURE_EXIT || 0);\n`);
            for (const component of ['inference_config.mjs', 'inference_gateway.mjs']) fs.writeFileSync(path.join(runtime, component), 'export {};\n');
            if (options.manifest !== false) fs.writeFileSync(path.join(home, 'inference-runtime.json'), JSON.stringify({ version: 1, release: 'release-001', nodePath: process.execPath }));
            const sentinel = path.join(project, 'opencode.json');
            fs.writeFileSync(sentinel, '{"model":"untouched"}');
            return { dir, home, project, entry, marker, sentinel };
        }
        function invocation(f: ReturnType<typeof fixture>, args: string[] = [], env: Partial<NodeJS.ProcessEnv> = {}, entry = f.entry) {
            const source = `$ProgressPreference = 'SilentlyContinue'; Set-Location -LiteralPath ${quote(f.project)}; $entryArgs = @(${args.map(quote).join(',')}); & ${quote(entry)} @entryArgs; exit $LASTEXITCODE`;
            const harness = path.join(f.dir, 'invoke.ps1');
            fs.writeFileSync(harness, '\uFEFF' + source);
            return { arguments: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], options: {
                cwd: f.dir, encoding: 'utf8', timeout: 20000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
                env: { ...process.env, AGENT_INSIGHT_HOME: '', PROXY_FIXTURE_EXIT: '0', ...env, NODE_ENV: process.env.NODE_ENV },
            } };
        }
        function run(f: ReturnType<typeof fixture>, args: string[] = [], env: Partial<NodeJS.ProcessEnv> = {}, entry = f.entry) {
            const command = invocation(f, args, env, entry);
            const result = spawnSync(executable, command.arguments, { ...command.options, encoding: 'utf8' });
            assert.ifError(result.error);
            return result;
        }
        async function runLive(f: ReturnType<typeof fixture>, args: string[], env: Partial<NodeJS.ProcessEnv>) {
            const command = invocation(f, args, env);
            const child = spawn(executable, command.arguments, command.options);
            let stdout = '', stderr = '';
            child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
            child.stdout.on('data', value => { stdout += value; });
            child.stderr.on('data', value => { stderr += value; });
            const [status] = await once(child, 'close');
            return { status, stdout, stderr };
        }
        test('default entry resolves a manifest in a Chinese, space and bracket path without PATH Node', () => {
            const f = fixture();
            const result = run(f, [], { PATH: '' });
            assert.equal(result.status, 0, result.stderr);
            const value = JSON.parse(result.stdout.trim());
            assert.deepEqual(value.args, ['configure', f.home, 'opencode']);
            assert.equal(fs.realpathSync(value.cwd), fs.realpathSync(f.project));
            assert.equal(value.execPath, process.execPath);
        });
        test('preserves Qoder flags, embedded JSON quotes, empty strings and trailing backslashes', () => {
            const f = fixture();
            const args = ['qoder', '--config-dir', 'C:\\模型 config\\', '--settings', '{"title":"中文 a b","path":"C:\\\\end\\\\"}', '', 'a"b', 'a\\"b', 'semi;$(literal)&', '--setting-sources', 'user,project'];
            const result = run(f, args);
            assert.equal(result.status, 0, result.stderr);
            assert.deepEqual(JSON.parse(result.stdout.trim()).args, ['configure', f.home, ...args]);
        });
        test('uses AGENT_INSIGHT_HOME independently of entry location and preserves exit code', () => {
            const f = fixture();
            const other = path.join(f.dir, '入口 中文'); fs.mkdirSync(other);
            const entry = path.join(other, 'model-proxy.ps1'); fs.copyFileSync(f.entry, entry);
            const result = run(f, ['opencode,qoder'], { AGENT_INSIGHT_HOME: f.home, PROXY_FIXTURE_EXIT: '23' }, entry);
            assert.equal(result.status, 23, result.stderr);
            assert.deepEqual(JSON.parse(result.stdout.trim()).args, ['configure', f.home, 'opencode,qoder']);
        });
        test('status forwards no configure operation', () => {
            const f = fixture(); const result = run(f, ['status']);
            assert.equal(result.status, 0, result.stderr);
            assert.deepEqual(JSON.parse(result.stdout.trim()).args, ['status', f.home]);
        });
        test('help works without locator or Node; invalid selection exits 2 without invoking proxy', () => {
            const f = fixture({ locator: false });
            const help = run(f, ['--help'], { PATH: '' });
            assert.equal(help.status, 0, help.stderr); assert.match(help.stdout, /Usage:/);
            assert.equal(run(f, ['unsupported']).status, 2);
            assert.equal(run(f, ['status', '--config-dir', 'x']).status, 2);
            assert.equal(fs.existsSync(f.marker), false);
        });
        test('missing locator fails before touching model config', () => {
            const f = fixture({ locator: false }); const result = run(f);
            assert.equal(result.status, 1); assert.match(result.stderr, /locator is missing/);
            assert.equal(fs.readFileSync(f.sentinel, 'utf8'), '{"model":"untouched"}');
            assert.equal(fs.existsSync(f.marker), false);
        });
        test('invalid manifest and missing manifest Node do not fall back to PATH', () => {
            const f = fixture();
            const file = path.join(f.home, 'inference-runtime.json');
            fs.writeFileSync(file, '{broken'); assert.equal(run(f).status, 1);
            fs.writeFileSync(file, JSON.stringify({ version: 1, release: 'release-001', nodePath: path.join(f.home, 'missing-node.exe') }));
            assert.equal(run(f).status, 1);
            fs.writeFileSync(file, JSON.stringify({ version: 2, release: 'release-001', nodePath: process.execPath }));
            const rejected = run(f); assert.equal(rejected.status, 1); assert.match(rejected.stderr, /Invalid inference runtime manifest/);
            assert.equal(fs.existsSync(f.marker), false);
        });
        test('UTF-8 BOM manifest and relative AGENT_INSIGHT_HOME resolve from the PowerShell location', () => {
            const f = fixture();
            const file = path.join(f.home, 'inference-runtime.json');
            fs.writeFileSync(file, '\uFEFF' + fs.readFileSync(file, 'utf8'));
            const result = run(f, ['opencode'], { AGENT_INSIGHT_HOME: path.relative(f.project, f.home) });
            assert.equal(result.status, 0, result.stderr);
            assert.equal(JSON.parse(result.stdout.trim()).args[1], f.home);
        });
        test('legacy node-path can fall back to PATH; absent Node fails without configuring', () => {
            const f = fixture({ manifest: false });
            fs.writeFileSync(path.join(f.home, 'inference-runtime/node-path'), path.join(f.home, 'removed-node.exe'));
            const result = run(f, ['qoder'], { PATH: path.dirname(process.execPath) });
            assert.equal(result.status, 0, result.stderr);
            assert.deepEqual(JSON.parse(result.stdout.trim()).args, ['configure', f.home, 'qoder']);
            const empty = fixture({ manifest: false });
            const missing = run(empty, [], { PATH: '' });
            assert.equal(missing.status, 1); assert.match(missing.stderr, /Node.js 20/);
            assert.equal(fs.existsSync(empty.marker), false);
        });
        test('forwards large UTF-8 stdout and stderr concurrently without losing the exit code', () => {
            const f = fixture();
            const size = 500000;
            const result = run(f, ['status'], { PROXY_FIXTURE_VOLUME: '1', PROXY_FIXTURE_CHARS: String(size), PROXY_FIXTURE_EXIT: '7' });
            assert.equal(result.status, 7, result.stderr.slice(0, 200));
            const stdout = result.stdout.split('\n').slice(1).join('\n');
            const hash = (value: string) => createHash('sha256').update(value).digest('hex');
            assert.equal(stdout.length, size); assert.equal(result.stderr.length, size);
            assert.equal(hash(stdout), hash('中'.repeat(size)));
            assert.equal(hash(result.stderr), hash('错'.repeat(size)));
        });
        test('real versioned proxy configures the project and exposes a working gateway', { timeout: 30000 }, async t => {
            const f = fixture();
            const runtimeDir = path.join(f.home, 'inference-versions/release-001');
            for (const component of ['inference_proxy.mjs', 'inference_config.mjs', 'inference_gateway.mjs']) {
                fs.copyFileSync(path.resolve('scripts', component), path.join(runtimeDir, component));
            }
            fs.mkdirSync(path.join(f.project, '.git'));
            const userHome = path.join(f.dir, 'isolated-user'); fs.mkdirSync(userHome);
            const upstream = http.createServer((req, res) => {
                req.resume(); res.writeHead(200, { 'content-type': 'application/json', 'X-Request-Id': 'powershell-service-id' });
                res.end('{"id":"powershell-response"}');
            });
            t.after(() => new Promise<void>(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections(); }));
            upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
            const address = upstream.address(); assert.ok(address && typeof address === 'object');
            const original = JSON.stringify({ provider: { mock: { npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${address.port}/v1` } } } });
            fs.writeFileSync(f.sentinel, original);
            t.after(async () => {
                const file = path.join(f.home, 'inference-proxy/runtime.json');
                if (!fs.existsSync(file)) return;
                const runtime = JSON.parse(fs.readFileSync(file, 'utf8'));
                assert.equal(runtime.runtimePath, path.join(runtimeDir, 'inference_proxy.mjs'));
                const response = await fetch(runtime.origin + '/_agent_insight/stop', { method: 'POST', headers: { 'x-agent-insight-control': runtime.token }, signal: AbortSignal.timeout(2000) });
                await response.text();
                for (let attempt = 0; attempt < 80; attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 25));
                    try { await fetch(runtime.origin + '/_agent_insight/health', { signal: AbortSignal.timeout(500) }); }
                    catch { return; }
                }
                throw new Error('PowerShell fixture daemon did not stop');
            });
            const result = await runLive(f, ['opencode'], { HOME: userHome, USERPROFILE: userHome,
                XDG_CONFIG_HOME: path.join(userHome, '.config'), OPENCODE_CONFIG: '', OPENCODE_CONFIG_DIR: '',
                OPENCODE_DISABLE_PROJECT_CONFIG: '', AGENT_INSIGHT_API_KEY: 'fixture-only' });
            assert.equal(result.status, 0, result.stderr);
            const report = JSON.parse(result.stdout.trim());
            assert.equal(report.managed.length, 1);
            assert.equal(fs.readFileSync(report.backups[0].original, 'utf8'), original);
            const managed = JSON.parse(fs.readFileSync(f.sentinel, 'utf8')).provider.mock.options.baseURL;
            const response = await fetch(managed + '/chat/completions', { method: 'POST', body: '{}' });
            assert.equal(response.status, 200); await response.text();
            assert.equal(response.headers.get('x-agent-insight-upstream-request-id'), 'powershell-service-id');
        });
    });
}

test('Windows daemon startup failures remain available in daemon.log', { skip: process.platform !== 'win32' }, async t => {
    const home = path.join(runRoot, 'startup-log');
    fs.mkdirSync(path.join(home, 'inference-proxy'), { recursive: true });
    const occupied = http.createServer();
    t.after(() => new Promise<void>(resolve => occupied.close(() => resolve())));
    occupied.listen(0, '127.0.0.1'); await once(occupied, 'listening');
    const address = occupied.address(); assert.ok(address && typeof address === 'object');
    fs.writeFileSync(path.join(home, 'inference-proxy/runtime.json'), JSON.stringify({ origin: `http://127.0.0.1:${address.port}` }));
    const result = spawnSync(process.execPath, [path.resolve('scripts/inference_proxy.mjs'), 'daemon', home], {
        encoding: 'utf8', timeout: 5000, windowsHide: true,
        env: { ...process.env, AGENT_INSIGHT_HOME: home, AGENT_INSIGHT_API_KEY: 'fixture-only' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(fs.readFileSync(path.join(home, 'inference-proxy/daemon.log'), 'utf8'), /EADDRINUSE/);
});
