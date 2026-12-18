import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { requestToast, watchToasts } from '../../../../extensions/observation/agent-runtimes/opencode/toast';
import { openCodeTerminal } from '../../../../extensions/observation/agent-runtimes/opencode/terminal';

test('v2 acknowledges only the active session after showing a warning and cleans up timeouts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'insight-toast-'));
  const shown: unknown[] = [];
  const close = watchToasts({ ui: { router: { current: () => ({ sessionID: 'active' }) },
    toast: { show(body) {
      if (body.message === 'reject') throw Error('unavailable');
      shown.push(body);
    } } } }, dir);
  t.after(() => { close(); rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(await Promise.all([requestToast('other', 'ignore', dir), requestToast('active', 'warn', dir),
    requestToast('active', 'reject', dir)]), [false, true, false]);
  assert.deepEqual(shown, [{ title: 'Agent Insight RAS', message: 'warn', variant: 'warning', duration: 10000 }]);
  close();
  assert.equal(await requestToast('active', 'headless', dir), false);
  assert.deepEqual(readdirSync(dir), []);
});

test('v1 keeps its native client toast request and checks the response', async () => {
  const adapter = openCodeTerminal({ client: { tui: { showToast: async ({ body }: any) =>
    ({ data: body.message === 'warn' && body.variant === 'warning' }) } } }, false, { reset() {}, push() {} });
  assert.equal(await adapter.notify('warn', 's'), true);
  assert.equal(await adapter.notify('failed', 's'), false);
});
