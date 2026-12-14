import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const baseline = '983eed111';
const files = [
    ['src/app/login/page.tsx', 'ea61cf185f1de1a4d3ff46926c095704120253cc5e33d7bfde138ef65bed8386'],
    ['src/components/shell/AppSidebar.tsx', 'a5f635fc4f652a6f2ced7d01451c2d49aa3d49dea1160dc6957e78837e6116d2'],
    ['src/lib/auth/auth-context.tsx', 'e80c13681d6e93ce9c55f899363d8c7eec7f8b634321039b6aebf2ea9bd9135e'],
] as const;

for (const [file, expected] of files) {
    test(`frontend entry remains byte-identical to ${baseline}: ${file}`, () => {
        const bytes = readFileSync(new URL('../' + file, import.meta.url));
        assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, `${file} differs from the approved frontend baseline ${baseline}`);
    });
}

function frontendSources(directory: URL): URL[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
        return entry.isDirectory() ? frontendSources(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
    });
}

test('product frontend has no alternate storage UI or client runtime mode branch', () => {
    for (const root of ['src/app/(main)/', 'src/app/login/', 'src/components/', 'src/lib/auth/', 'src/lib/client/']) {
        for (const file of frontendSources(new URL('../' + root, import.meta.url))) {
            const source=readFileSync(file,'utf8');
            if(file.pathname.endsWith('.tsx')||root==='src/lib/client/')assert.doesNotMatch(source,/isStorageCoreEnabled|NEXT_PUBLIC_AGENT_INSIGHT_TRACE_STORAGE/,file.pathname);
            assert.doesNotMatch(source, /StorageCoreTracePage|storage-core-trace-model|useCoreAuthHook|use-core-auth|CoreAuthProvider|CoreLoginForm|core-login-form/, file.pathname);
        }
    }
});

test('original Trace detail component retains bounded scrolling and no alternate paged UI', () => {
 const source=readFileSync('src/app/(main)/trace/page.tsx','utf8');
 assert.match(source,/<AgentTraceView/);
 assert.doesNotMatch(source,/<CoreTraceGate|<PagedSpanBrowser/);
 assert.match(source,/paged=1|paged.*1/);
 const detail=readFileSync('src/components/observe/AgentTraceView.tsx','utf8');
 assert.match(detail,/ScrollContinuation/);
 assert.doesNotMatch(detail,/已加载.*\/|Loaded.*\$\{/);
});
