import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import path from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, cpSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { autoGenInstallCommand, autoGenIntegrationCode, parseAutoGenManifest } from '@/lib/ingest/setup/autogen-install';
const manifest = { schema: 1, version: '0.1.0', artifacts: [
    { distribution: 'agent-insight-autogen', version: '0.1.0', filename: 'agent_insight_autogen-0.1.0-py3-none-any.whl', sha256: 'a'.repeat(64) },
] };
test('AutoGen command installs only Trace and preserves deployment prefixes', () => {
    const command = autoGenInstallCommand('https://insight.example/prefix', parseAutoGenManifest(manifest));
    assert.equal(command, 'python -m pip install "https://insight.example/prefix/autogen/packages/0.1.0/agent_insight_autogen-0.1.0-py3-none-any.whl"');
});
test('AutoGen manifest rejects malformed metadata and extra artifacts', () => {
    for (const value of [null, {}, { ...manifest, version: '../other' }, { ...manifest, artifacts: [] },
        { ...manifest, artifacts: [null] }, { ...manifest, artifacts: [...manifest.artifacts, ...manifest.artifacts] },
        { ...manifest, version: '0.2.0' }, { ...manifest, artifacts: [{ ...manifest.artifacts[0], filename: '../bad.whl' }] },
        { ...manifest, artifacts: [{ ...manifest.artifacts[0], sha256: 'bad' }] }]) assert.throws(() => parseAutoGenManifest(value));
});
test('AutoGen command rejects credentials and shell interpolation', () => {
    for (const url of ['https://user:pass@host', 'https://host/$(touch)', 'file:///tmp/sdk', 'https://host/?key=x', 'https://host/`cmd`']) {
        assert.throws(() => autoGenInstallCommand(url, parseAutoGenManifest(manifest)));
    }
});
test('AutoGen refresh handles same-version cached wheels without upgrading dependencies', () => {
    const command = autoGenInstallCommand('https://insight.example', parseAutoGenManifest(manifest), true);
    assert.match(command, /--force-reinstall --no-deps --no-cache-dir/);
    assert.doesNotMatch(command, /--upgrade|autogen-agentchat/);
});
test('AutoGen snippet uses the current factory and automatic lifecycle', () => {
    const snippets = autoGenIntegrationCode();
    assert.equal(snippets.imports.before, 'from autogen_agentchat.agents import AssistantAgent');
    assert.equal(snippets.run.before, 'result = await team.run(task=task)');
    const code = snippets.imports.after + '\n' + snippets.run.after;
    assert.match(snippets.imports.after, /import AssistantAgent/);
    assert.match(snippets.run.after, /import AutoGenTrace/);
    assert.match(code, /async with AutoGenTrace.from_env\(\) as insight:/);
    assert.match(code, /await insight.run\(team, task=task\)/);
    assert.doesNotMatch(code, /ras|dotenv|TracedAssistantAgent/);
});
test('AutoGen card is wired into install page and handles unavailable packages', () => {
    const page = readFileSync('src/app/(main)/accessconfig/install/page.tsx', 'utf8');
    const card = readFileSync('src/components/accessconfig/AutoGenInstallCard.tsx', 'utf8');
    assert.match(page, /<AutoGenInstallCard/);
    assert.match(card, /controller.abort\(\)/);
    assert.match(card, /Packages unavailable/);
    assert.match(card, /<details/);
    assert.doesNotMatch(card, /RAS|ras=True|python-dotenv/);
});

test('AutoGen release hooks build packages and fail rather than publishing stale artifacts', () => {
    const project = JSON.parse(readFileSync('package.json', 'utf8'));
    assert.match(project.scripts.predev, /node scripts\/build-autogen-packages.cjs --optional$/);
    assert.match(project.scripts.prebuild, /node scripts\/build-autogen-packages.cjs --optional$/);
    assert.match(project.scripts.prepack, /prepare-npm-package.js/);
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    assert.match(dockerfile, /python3-venv/);
    assert.match(dockerfile, /build-autogen-packages.cjs --check/);
    assert.match(readFileSync('scripts/prepare-npm-package.js', 'utf8'), /autoGenPackages.buildAutoGenPackages\(packageRoot\)/);
    const original = new Error('Python build failed');
    const sandboxModule = { exports: {} as { buildAutoGenPackages: (root: string) => void } };
    vm.runInNewContext(readFileSync('scripts/build-autogen-packages.cjs', 'utf8'), {
        module: sandboxModule, __dirname: '/scripts', process: { platform: process.platform },
        require: (name: string) => name === 'node:path' ? path : {
            execFileSync: () => { throw original; },
        },
    });
    assert.throws(() => sandboxModule.exports.buildAutoGenPackages('/source'), error => error === original);
});

function packageFixture(run: (root: string) => void) {
    const root = mkdtempSync(path.join(tmpdir(), 'autogen-source-build-'));
    try {
        mkdirSync(path.join(root, 'scripts/autogen_trace'), { recursive: true });
        cpSync('scripts/build-autogen-packages.cjs', path.join(root, 'scripts/build-autogen-packages.cjs'));
        writeFileSync(path.join(root, 'scripts/autogen_trace/pyproject.toml'), '[project]\nversion = "0.1.0"\n');
        run(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

function writeFixtureArtifacts(root: string) {
    const directory = path.join(root, 'public/autogen/packages');
    mkdirSync(path.join(directory, '0.1.0'), { recursive: true });
    const wheel = Buffer.from('fixture wheel bytes');
    const value = { ...manifest, artifacts: [{ ...manifest.artifacts[0], sha256: createHash('sha256').update(wheel).digest('hex') }] };
    writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(value));
    writeFileSync(path.join(directory, '0.1.0', value.artifacts[0].filename), wheel);
}

test('AutoGen source npm dev/build hooks continue without Python or artifacts', { skip: process.platform === 'win32' }, () => {
    packageFixture(root => {
        const bin = path.join(root, 'bin');
        mkdirSync(bin);
        symlinkSync(process.execPath, path.join(bin, 'node'));
        const env = { ...process.env, PATH: bin, npm_config_script_shell: '/bin/sh' };
        assert.equal((spawnSync('python3', ['--version'], { env }).error as NodeJS.ErrnoException | undefined)?.code, 'ENOENT');
        assert.equal((spawnSync('python', ['--version'], { env }).error as NodeJS.ErrnoException | undefined)?.code, 'ENOENT');
        const source = JSON.parse(readFileSync('package.json', 'utf8'));
        // Keep the actual npm hooks; replace unrelated catalog generation and the long-running Web commands.
        mkdirSync(path.join(root, 'scripts/benchmark'), { recursive: true });
        writeFileSync(path.join(root, 'scripts/benchmark/generate-catalog.cjs'), '');
        writeFileSync(path.join(root, 'web-command.cjs'), 'console.log("WEB_COMMAND_REACHED")');
        writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: {
            predev: source.scripts.predev, dev: 'node web-command.cjs',
            prebuild: source.scripts.prebuild, build: 'node web-command.cjs',
        } }));
        const npm = process.env.npm_execpath || path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js');
        for (const command of ['dev', 'build']) {
            const result = spawnSync(process.execPath, [npm, 'run', command], { cwd: root, env, encoding: 'utf8', timeout: 15000 });
            assert.equal(result.status, 0, result.stdout + result.stderr);
            assert.match(result.stdout, /WEB_COMMAND_REACHED/);
            assert.match(result.stderr, /Web startup\/build can continue/);
        }
        const strict = spawnSync(process.execPath, ['scripts/build-autogen-packages.cjs'], { cwd: root, env, encoding: 'utf8' });
        assert.notEqual(strict.status, 0, 'Release builds must fail without Python');
        const check = spawnSync(process.execPath, ['scripts/build-autogen-packages.cjs', '--check'], { cwd: root, env, encoding: 'utf8' });
        assert.notEqual(check.status, 0, 'Images must reject missing artifacts');
        writeFixtureArtifacts(root);
        const reused = spawnSync(process.execPath, ['scripts/build-autogen-packages.cjs', '--optional'], { cwd: root, env, encoding: 'utf8' });
        assert.equal(reused.status, 0);
        assert.equal(reused.stderr, '');
        assert.equal(spawnSync(process.execPath, ['scripts/build-autogen-packages.cjs', '--check'], { cwd: root, env }).status, 0);
    });
});

test('AutoGen artifact checks reject tampered wheels and stale manifests', () => {
    packageFixture(root => {
        writeFixtureArtifacts(root);
        const script = path.resolve('scripts/build-autogen-packages.cjs');
        const check = () => execFileSync(process.execPath, ['-e', 'require(process.argv[1]).checkAutoGenPackages(process.argv[2])', script, root], { stdio: 'pipe' });
        check();
        writeFileSync(path.join(root, 'public/autogen/packages/0.1.0', manifest.artifacts[0].filename), 'tampered');
        assert.throws(check);
        writeFixtureArtifacts(root);
        writeFileSync(path.join(root, 'scripts/autogen_trace/pyproject.toml'), '[project]\nversion = "0.2.0"\n');
        assert.throws(check);
    });
});
