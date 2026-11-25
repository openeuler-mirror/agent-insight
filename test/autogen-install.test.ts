import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import path from 'node:path';
import { readFileSync } from 'node:fs';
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
    assert.match(project.scripts.predev, /node scripts\/build-autogen-packages.cjs/);
    assert.match(project.scripts.prebuild, /node scripts\/build-autogen-packages.cjs/);
    assert.match(project.scripts.prepack, /prepare-npm-package.js/);
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    assert.match(dockerfile, /python3-venv/);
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
