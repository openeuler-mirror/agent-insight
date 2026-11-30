import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as httpsServer, get as httpsGet } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('../../', import.meta.url);
const platform = 'https://insight.test';
const projectId = 'external-test';
const clientId = 'insight-oidc-test';
const secret = 'synthetic-oidc-client-credential';
const organizationSecret = 'verified-organization-cookie';

async function launch(env, cleanups) {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, OBS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stderr.on('data', data => { output = (output + data).slice(-5000); });
  const closed = new Promise(resolve => child.once('close', resolve));
  cleanups.push(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    if (await Promise.race([closed.then(() => false), delay(3000, true, { ref: false })])) {
      child.kill('SIGKILL');
      await closed;
    }
  });
  const url = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    try { if ((await fetch(url + '/health', { signal: AbortSignal.timeout(500) })).ok) return url; } catch {}
    await delay(100);
  }
  throw new Error('Platform did not start. ' + output);
}

const digest = value => createHash('sha256').update(value).digest('base64url');
const jwtPart = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const readCookie = (reply, name) => reply.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0];

test('native organization and OIDC authenticate through real TLS providers with one-time cross-instance completion', { timeout: 120_000 }, async t => {
  const cleanups = [];
  const dir = await mkdtemp(join(tmpdir(), 'agent-insight-external-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const stack = 'external-identity-st-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'postgresql', ...args], {
    cwd: root, env: { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' },
    encoding: 'utf8', timeout: 70_000,
  });
  t.after(async () => {
    try { for (const cleanup of cleanups.reverse()) await cleanup(); }
    finally { compose('down', '-v', '--timeout', '3'); }
  });
  compose('up', '-d', '--wait', '--wait-timeout', '60', 'postgresql', 'clickhouse');
  const keyPath = join(dir, 'key.pem');
  const caPath = join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath,
    '-out', caPath, '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(caPath)]);
  const idKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...idKey.publicKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'RS256', use: 'sig' };
  const codes = new Map();
  let tokenCalls = 0;
  let lastOrganizationCookie;
  let issuer;
  const interactivePassword = 'synthetic-interactive-runtime-secret';
  const interactiveAuth = 'Basic ' + Buffer.from('opencode:' + interactivePassword).toString('base64');
  const subscribers = new Set();
  const sessions = new Map();
  const dialogReplies = [];
  function event(sessionID, type, fields = {}) {
    for (const stream of subscribers) stream.write('data: ' + JSON.stringify({ type, properties: { sessionID, ...fields } }) + '\n\n');
  }
  const provider = httpsServer({ key, cert }, async (req, res) => {
    const send = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    const url = new URL(req.url, issuer);
    if (url.pathname === '/session' || url.pathname.startsWith('/session/') ||
        url.pathname === '/event' || url.pathname.startsWith('/question/')) {
      if (req.headers.authorization !== interactiveAuth) return send(401, {});
      if (url.pathname === '/event') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"type":"server.connected"}\n\n');
        subscribers.add(res);
        res.once('close', () => subscribers.delete(res));
        return;
      }
      let payload;
      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        payload = JSON.parse(raw);
      }
      if (url.pathname === '/session') {
        assert.ok(payload.permission.some(rule => rule.permission === '*' && rule.action === 'deny'));
        const id = 'runtime-' + randomUUID();
        sessions.set(id, '');
        return send(200, { id });
      }
      const target = /^\/session\/([a-z0-9-]+)\/(.+)$/.exec(url.pathname);
      if (target) {
        const [, id, route] = target;
        if (!sessions.has(id)) return send(404, {});
        if (route === 'prompt_async') {
          const prompt = payload.parts[0].text;
          sessions.set(id, prompt.includes('Generator interaction acceptance')
            ? '---\nname: dialogue-skill\ndescription: Interactive acceptance\n---\n\n# Instructions\n\n1. Follow the answer.'
            : 'Interactive provider response.');
          event(id, 'question.asked', { id: id + '-question', questions: [{ question: 'Which region?', options: [{ label: 'Global' }] }] });
          return send(200, {});
        }
        if (route === 'permissions/' + id + '-permission') {
          dialogReplies.push(payload.response);
          event(id, 'session.idle');
          return send(200, true);
        }
        if (route === 'message') return send(200, [{ info: { role: 'assistant' }, parts: [{ type: 'text', text: sessions.get(id) }] }]);
        if (route === 'abort') return send(200, true);
      }
      const question = /^\/question\/([a-z0-9-]+)-question\/(reply|reject)$/.exec(url.pathname);
      if (question) {
        const [, id, action] = question;
        dialogReplies.push(payload.answers ?? null);
        if (action === 'reject') event(id, 'session.idle');
        else event(id, 'permission.asked', { id: id + '-permission', permission: 'read', title: 'Read selected evidence', patterns: ['reference.txt'] });
        return send(200, true);
      }
      return send(404, {});
    }
    if (url.pathname === '/authorize') {
      assert.equal(url.searchParams.get('client_id'), clientId);
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      assert.ok(url.searchParams.get('scope').split(' ').includes('openid'));
      const code = randomUUID();
      codes.set(code, { challenge: url.searchParams.get('code_challenge'), nonce: url.searchParams.get('nonce') });
      const callback = new URL(url.searchParams.get('redirect_uri'));
      callback.searchParams.set('state', url.searchParams.get('state'));
      callback.searchParams.set('code', code);
      res.writeHead(302, { Location: callback.href }).end();
      return;
    }
    if (url.pathname === '/token') {
      let raw = '';
      for await (const chunk of req) raw += chunk.toString();
      const form = new URLSearchParams(raw);
      tokenCalls++;
      const code = form.get('code');
      const saved = codes.get(code);
      codes.delete(code);
      if (!saved || digest(form.get('code_verifier')) !== saved.challenge || form.get('client_secret') !== secret ||
          form.get('client_id') !== clientId) return send(400, { error: 'invalid_grant' });
      const iat = Math.floor(Date.now() / 1000);
      const message = jwtPart({ alg: 'RS256', kid: jwk.kid }) + '.' + jwtPart({
        iss: issuer, aud: clientId, sub: 'stable-employee-id', nonce: saved.nonce, iat, exp: iat + 120, groups: ['insight'],
      });
      const signature = sign('RSA-SHA256', Buffer.from(message), idKey.privateKey).toString('base64url');
      return send(200, { id_token: message + '.' + signature });
    }
    if (url.pathname === '/keys') return send(200, { keys: [jwk] });
    if (url.pathname === '/whoami') {
      lastOrganizationCookie = req.headers.cookie;
      if (lastOrganizationCookie !== 'enterprise_session=' + organizationSecret) return send(401, {});
      return send(200, { data: { id: 'enterprise-stable-id' } });
    }
    send(404, {});
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => { provider.closeAllConnections(); return new Promise(resolve => provider.close(resolve)); });
  issuer = 'https://127.0.0.1:' + provider.address().port;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(OBS_|OBSERVATION_|EVALUATION_|DIAGNOSIS_|PLATFORM_|OPTIMIZATION_)/.test(name)));
  Object.assign(env, {
    OBS_DATABASE_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    OBS_CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    OBS_CLICKHOUSE_DATABASE: 'default', OBS_PROJECT_ID: projectId, OBS_TOKEN: randomUUID(), OBS_HOST: '127.0.0.1',
    OBS_ARTIFACT_DIRECTORY: dir, NODE_EXTRA_CA_CERTS: caPath, PLATFORM_EXTERNAL_LOGIN_ORIGIN: platform,
  });
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  function request(host, path, cookie, method) {
    return fetch(host + path, { method, redirect: 'manual', headers: { Origin: platform, ...(cookie ? { Cookie: cookie } : {}) } });
  }
  function followProvider(url) {
    return new Promise((resolve, reject) => httpsGet(url, { ca: cert }, response => {
      response.resume();
      if (response.statusCode !== 302) reject(new Error('Provider did not issue an authorization redirect.'));
      else resolve(new URL(response.headers.location));
    }).on('error', reject));
  }

  const oidc = { ...env, PLATFORM_EXTERNAL_LOGIN_MODE: 'idaas_oauth', PLATFORM_OIDC_ISSUER: issuer,
    PLATFORM_OIDC_AUTHORIZE_URL: issuer + '/authorize', PLATFORM_OIDC_TOKEN_URL: issuer + '/token', PLATFORM_OIDC_JWKS_URL: issuer + '/keys',
    PLATFORM_OIDC_CLIENT_ID: clientId, PLATFORM_OIDC_CLIENT_SECRET: secret, PLATFORM_OIDC_ALLOWED_GROUPS: 'insight' };
  const [one, two] = await Promise.all([launch(oidc, cleanups), launch(oidc, cleanups)]);
  assert.deepEqual(await (await request(one, '/v1/auth/login-mode')).json(), { mode: 'idaas_oauth' });
  const begin = await request(one, '/v1/auth/idaas-oauth/authorize?returnTo=%2Fmetrics');
  assert.equal(begin.status, 302);
  const callback = await followProvider(begin.headers.get('location'));
  const route = callback.pathname + callback.search;
  const wrongBrowser = await request(two, route);
  const wrongRedirect = new URL(wrongBrowser.headers.get('location'), platform);
  assert.equal(wrongRedirect.searchParams.get('idaasError'), 'invalid_state');
  assert.ok(wrongRedirect.searchParams.get('errorId') && wrongRedirect.searchParams.get('requestId'));
  assert.equal(tokenCalls, 0);
  const accepted = await request(two, route, readCookie(begin, 'ai_idaas_state'));
  const next = new URL(accepted.headers.get('location'), platform);
  assert.equal(next.searchParams.get('idaas'), 'complete');
  assert.equal(next.searchParams.get('returnTo'), '/metrics');
  assert.ok(!next.href.includes(callback.searchParams.get('code')));
  const completeCookie = readCookie(accepted, 'ai_idaas_completion');
  const attempts = await Promise.all([one, two].map(host => request(host, '/v1/auth/idaas-oauth/complete', completeCookie, 'POST')));
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 401]);
  assert.equal(tokenCalls, 1);
  const session = readCookie(attempts.find(response => response.ok), 'ai_account_session');
  const idRoute = '/v1/projects/' + projectId + '/access/identity';
  const identity = await (await request(two, idRoute, session)).json();
  assert.match(identity.principalId, /^external:/);
  assert.equal(identity.projectId, projectId);
  assert.equal((await request(one, '/v1/projects/unrelated/access/identity', session)).status, 403);
  const replay = await request(one, route, readCookie(begin, 'ai_idaas_state'));
  assert.match(replay.headers.get('location'), /idaasError=invalid_state/);
  assert.equal(tokenCalls, 1);

  const organization = { ...env, PLATFORM_EXTERNAL_LOGIN_MODE: 'organization',
    PLATFORM_ORGANIZATION_LOGIN_URL: issuer + '/organization-login', PLATFORM_ORGANIZATION_USERINFO_URL: issuer + '/whoami',
    PLATFORM_ORGANIZATION_COOKIE: 'enterprise_session' };
  const org = await launch(organization, cleanups);
  assert.deepEqual(await (await request(org, '/v1/auth/login-mode')).json(), { mode: 'organization' });
  assert.equal((await request(org, '/v1/auth/organization')).status, 401);
  const navigation = await request(org, '/v1/auth/organization?continue=1&returnTo=%2F%2Fevil.test');
  const orgLogin = new URL(navigation.headers.get('location'));
  assert.equal(orgLogin.origin, issuer);
  assert.equal(new URL(orgLogin.searchParams.get('returnTo')).searchParams.get('returnTo'), '/trace');
  const verified = await request(org, '/v1/auth/organization', 'enterprise_session=' + organizationSecret + '; private_cookie=never-forward');
  assert.equal(verified.status, 200);
  assert.equal(lastOrganizationCookie, 'enterprise_session=' + organizationSecret);
  const restored = await request(org, idRoute, readCookie(verified, 'ai_account_session'));
  assert.equal(restored.status, 200);
  assert.notEqual((await restored.json()).principalId, identity.principalId);

  await t.test('interactive Console and generator replies reach the scoped native OpenCode session', async () => {
    const interactive = { ...oidc, PLATFORM_INTERACTIVE_OPENCODE_ORIGIN: issuer, PLATFORM_INTERACTIVE_OPENCODE_PASSWORD: interactivePassword };
    const [start, answer] = await Promise.all([launch(interactive, cleanups), launch(interactive, cleanups)]);
    const auth = 'Bearer ' + env.OBS_TOKEN;
    const post = (host, path, body, key) => fetch(host + path, { method: 'POST', redirect: 'manual',
      headers: { Authorization: auth, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    async function* events(reply) {
      assert.equal(reply.status, 200, await (reply.ok ? Promise.resolve('') : reply.clone().text()));
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const bytes of reply.body) {
        buffer += decoder.decode(bytes, { stream: true });
        while (buffer.includes('\n\n')) {
          const end = buffer.indexOf('\n\n');
          const raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = raw.split('\n').find(line => line.startsWith('data: '));
          if (!data) continue;
          const value = JSON.parse(data.slice(6));
          if (value.mode) yield { event: value.mode, data: value.payload };
          else yield { event: raw.split('\n')[0].slice(7), data: value };
        }
      }
    }
    async function waitFor(iterator, expected) {
      while (true) {
        const item = await iterator.next();
        if (item.done) throw new Error('Stream ended before ' + expected);
        if (item.value.event === 'error') throw new Error(JSON.stringify(item.value.data));
        if (item.value.event === expected) return item.value.data;
      }
    }
    const stream = '/v1/platform/agent/stream';
    const response = (host, scope, data, requestKey) => post(host, '/v1/platform/agent/respond', { projectId, scope, ...data }, requestKey);
    const console = events(await post(start, stream, { projectId, query: 'Ask and confirm.', interactionTimeoutMs: 5000 }, 'interactive-console'));
    const { streamId } = await waitFor(console, 'ready');
    const scope = { kind: 'agent-stream', streamId };
    const { requestId } = await waitFor(console, 'question');
    const question = { requestId, kind: 'question', reply: [['Global']] };
    assert.equal((await response(answer, { ...scope, streamId: 'invalid' }, question, 'wrong-scope')).status, 404);
    const otherAccount = await fetch(answer + '/v1/platform/agent/respond', { method: 'POST',
      headers: { Cookie: session, 'Content-Type': 'application/json', 'Idempotency-Key': 'wrong-actor' },
      body: JSON.stringify({ projectId, scope, ...question }),
    });
    assert.equal(otherAccount.status, 404);
    assert.equal((await response(answer, scope, question, 'exact-question')).status, 200);
    assert.equal((await response(start, scope, question, 'exact-question')).status, 200);
    assert.equal((await response(start, scope, { ...question, reply: null }, 'changed-answer')).status, 409);
    const permission = await waitFor(console, 'permission');
    assert.equal((await response(answer, scope, { requestId: permission.requestId, kind: 'permission', reply: 'once' }, 'exact-permission')).status, 200);
    assert.equal((await waitFor(console, 'done')).output, 'Interactive provider response.');
    assert.deepEqual(dialogReplies, [[['Global']], 'once']);

    const timeout = events(await post(start, stream, { projectId, query: 'Question expires.', interactionTimeoutMs: 100 }, 'interactive-timeout'));
    const inactiveScope = { kind: 'agent-stream', streamId: (await waitFor(timeout, 'ready')).streamId };
    const waiting = await waitFor(timeout, 'question');
    const expired = await waitFor(timeout, 'interaction_timeout');
    assert.equal(expired.error.code, 'RUNTIME_INTERACTION_TIMEOUT');
    assert.ok(expired.error.error_id && expired.error.request_id);
    assert.equal((await response(answer, inactiveScope, { requestId: waiting.requestId, kind: 'question', reply: null }, 'late-answer')).status, 404);
    await waitFor(timeout, 'done');

    const generator = '/v1/projects/' + projectId + '/optimization/skill-generator';
    const created = await post(start, generator + '/sessions', { title: 'Interactive draft' }, 'interactive-draft');
    assert.equal(created.status, 201);
    const sessionId = (await created.json()).session.id;
    const dialogue = events(await post(start, generator + '/chat',
      { threadId: sessionId, message: 'Generator interaction acceptance', scenario: 'general' }, 'interactive-generator'));
    const generating = await waitFor(dialogue, 'question');
    const draft = { kind: 'generator', sessionId };
    assert.equal((await response(answer, draft, { requestId: generating.requestId, kind: 'question', reply: [['Global']] }, 'generator-question')).status, 200);
    const approval = await waitFor(dialogue, 'permission');
    assert.equal((await response(answer, draft, { requestId: approval.requestId, kind: 'permission', reply: 'once' }, 'generator-permission')).status, 200);
    await waitFor(dialogue, 'done');
    const data = await (await fetch(answer + generator + '/sessions/' + sessionId, { headers: { Authorization: auth } })).json();
    assert.match(data.session.files[0].content, /Interactive acceptance/);
  });
});
