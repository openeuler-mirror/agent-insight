import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const setupContext = '/v1/projects/default';
const settings = setupContext + '/platform/model-config';

export async function scenario001(ctx) {
  const { page, origin, browserContext, request, stage, username, modelOrigin, modelName } = ctx;
  await stage('login', async () => {
    await ctx.login();
    await page.reload();
    assert.notEqual(new URL(page.url()).pathname, '/login');
    assert.ok((await browserContext.cookies(origin)).some(cookie => cookie.name === 'ai_account_session'));

    const accountsPath = '/v1/access/admin/accounts';
    const submitted = path => page.waitForResponse(response =>
      new URL(response.url()).pathname === path && response.request().method() === 'POST');
    await browserContext.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const verifyCopied = async (row, credential) => {
      await row.getByRole('button', { name: '复制', exact: true }).click();
      await row.getByText('账号名和激活密码已复制到剪贴板。', { exact: true }).waitFor();
      const matches = await page.evaluate(async ({ username, initialPassword }) =>
        await navigator.clipboard.readText() === username + '\n' + initialPassword, credential);
      assert.ok(matches, 'The account name and activation password must both be copied');
    };

    const member = 'first-login-member';
    await page.goto(origin + '/config/accounts');
    await page.getByRole('textbox', { name: '账号名或邮箱' }).fill(member);
    const creation = submitted(accountsPath);
    await page.getByRole('button', { name: '新建账号', exact: true }).click();
    const created = await creation;
    assert.equal(created.status(), 201);
    const credential = await created.json();
    const { initialPassword } = credential;
    const createdDialog = page.getByRole('dialog', { name: '账号已创建' });
    await verifyCopied(createdDialog.getByRole('listitem'), credential);
    await createdDialog.getByRole('button', { name: '关闭', exact: true }).click();

    const batchUsernames = ['first-batch-member-a', 'first-batch-member-b'];
    await page.getByRole('button', { name: '批量导入', exact: true }).click();
    const importDialog = page.getByRole('dialog', { name: '批量导入账号' });
    await importDialog.getByRole('textbox', { name: '账号列表' }).fill(batchUsernames.join('\n'));
    const batch = submitted(accountsPath + '/batch');
    await importDialog.getByRole('button', { name: '导入', exact: true }).click();
    const imported = await batch;
    assert.equal(imported.status(), 200);
    const batchCredentials = (await imported.json()).created;
    assert.deepEqual(batchCredentials.map(item => item.username), batchUsernames);
    for (const item of batchCredentials) {
      await verifyCopied(importDialog.getByRole('listitem').filter({ hasText: item.username }), item);
    }
    await importDialog.getByRole('button', { name: '取消', exact: true }).click();
    const memberContext = await browserContext.browser().newContext({ locale: 'zh-CN' });
    try {
      const memberPage = await memberContext.newPage();
      await memberPage.goto(origin + '/login');
      await memberPage.locator('#username').fill(member);
      await memberPage.locator('#password').fill(initialPassword);
      await memberPage.getByRole('button', { name: /登录|Sign In/i }).click();
      await memberPage.waitForURL(url => url.pathname === '/config/password');
      const password = 'Core-e2e-' + randomUUID();
      await memberPage.locator('#new-password').fill(password);
      await memberPage.locator('#confirm-password').fill(password);
      await memberPage.locator('form button[type=submit]').click();
      await memberPage.waitForURL(url => url.pathname !== '/config/password');
      await memberPage.reload();
      assert.ok((await memberContext.cookies(origin)).some(cookie => cookie.name === 'ai_account_session'));
      assert.notEqual(new URL(memberPage.url()).pathname, '/login');
    } finally {
      await memberContext.close();
    }
    return { username, credentialCopiesVerified: 1 + batchCredentials.length, firstLoginPasswordChanged: true, sessionPersists: true };
  });

  await stage('model', async () => {
    const name = 'E2E 模型配置';
    await page.goto(origin + '/modelconfig/registry');
    await page.getByRole('button', { name: /新增模型|New Model/ }).click();
    await page.getByRole('button').filter({ hasText: 'DeepSeek (Official)' }).click();
    const editor = page.locator('form').filter({ has: page.locator('input[name=name]') });
    await editor.locator('input[name=name]').fill(name);
    await editor.getByPlaceholder('https://api.deepseek.com', { exact: true }).fill(modelOrigin + '/v1');
    await editor.getByPlaceholder('deepseek-v4-flash / gpt-4o / ...', { exact: true }).fill(modelName);
    await editor.locator('input[name=apiKey]').fill('core-e2e-model-key');
    const test = page.waitForResponse(response => new URL(response.url()).pathname === settings + '/test' && response.request().method() === 'POST');
    const save = page.waitForResponse(response => new URL(response.url()).pathname === settings && response.request().method() === 'POST');
    await editor.getByRole('button', { name: /测试连接并保存|Test & Save/ }).click();
    assert.equal((await test).status(), 200);
    assert.equal((await save).status(), 200);
    await page.getByText(name, { exact: true }).first().waitFor();
    await page.reload();
    await page.getByText(name, { exact: true }).first().waitFor();
    const saved = await request(settings + '?view=registry');
    const configuration = saved.configs.find(item => item.name === name);
    assert.equal(configuration?.model, modelName);
    assert.equal(saved.activeConfigId, configuration.id);
    assert.ok(!JSON.stringify(saved).includes('core-e2e-model-key'));
    return { model: modelName, connectionTested: true, defaultModelId: configuration.id };
  });

  await stage('client-install', async () => {
    await page.goto(origin + '/accessconfig/install');
    await page.getByText('OpenCode', { exact: true }).first().waitFor();
    const major = page.getByRole('combobox', { name: 'OpenCode 主版本' });
    assert.equal(await major.inputValue(), '');
    await major.selectOption('1');
    await page.locator('code').filter({ hasText: "--opencode-major '1'" }).first().waitFor();
    await major.selectOption('2');
    await page.locator('code').filter({ hasText: 'opencode-major=2' }).first().waitFor();
    await major.selectOption('');
    assert.equal(await page.locator('code').filter({ hasText: 'opencode-major' }).count(), 0);
    await ctx.installOpenCode();
    const platform = process.platform === 'darwin' ? 'macos' : 'linux';
    const install = await request('/v1/platform/reliability/install-tokens', { method: 'POST', status: 201, body: { platform } });
    const prefix = setupContext + '/platform/reliability/clients';
    const device = await request(prefix + '/register', { method: 'POST', status: 201, body: {
      installToken: install.installToken, client: { name: 'E2E OpenCode device', hostname: 'core-e2e-setup', agentVersion: 'core-e2e' },
      capabilities: { platforms: [{ id: 'opencode', models: [modelName] }] },
    } });
    const { principalId } = await request(setupContext + '/access/identity');
    assert.equal(device.user, principalId);
    assert.ok(device.clientId && device.deviceCredential);
    await request(prefix + '/heartbeat', { method: 'POST', headers: { Authorization: 'Bearer ' + device.deviceCredential },
      body: { agentVersion: 'core-e2e' } });
    const { items } = await request('/v1/platform/reliability/clients?keyword=core-e2e-setup');
    const entry = items.find(item => item.id === device.clientId);
    assert.ok(entry?.platforms.some(item => item.id === 'opencode' && item.models.includes(modelName)));
    await page.goto(origin + '/accessconfig/client');
    await page.getByRole('button', { name: /E2E OpenCode device/ }).waitFor();
    return { owner: username, clientId: entry.id, collector: 'opencode', registered: true };
  });
}
