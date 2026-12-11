// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseSubmission, patchClassic, patchNeo } from '../server/catalog.js';
import { onRequest } from '../functions/api/[[path]].js';

const site = 'https://translations.example.com';
const env = {
  SITE_ORIGIN: site,
  GITHUB_CLIENT_ID: 'oauth-id',
  GITHUB_CLIENT_SECRET: 'oauth-secret',
  SESSION_KEY: '56'.repeat(32),
};
const upstream = '/repos/ProjectLuna-org/LunaLauncher-Translations';
const fork = '/repos/contributor/LunaLauncher-Translations';
const base = 'a'.repeat(40);
const commit = 'b'.repeat(40);
const id = 'a'.repeat(32);
const branch = `luna-translation/neo-zh-CN/${id}`;
const classic = readFileSync(new URL('../classic/zh.ts', import.meta.url), 'utf8');
const originalJSON = '{\n  "menu": {\n    "welcome": "你好，{name}"\n  }\n}\n';
const change = {
  key: ['menu', 'welcome'],
  before: { values: ['你好，{name}'], unfinished: false },
  after: ['欢迎，{name}'],
};

function invoke(path, { cookies, body, origin } = {}, bindings = env) {
  return onRequest({
    env: bindings,
    request: new Request(site + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...cookies && { Cookie: cookies }, ...origin && { Origin: origin },
        ...body && { 'Content-Type': 'application/json' } },
      body: body ? JSON.stringify(body) : undefined,
    }),
  });
}

test('Classic editing changes only the translation and preserves XML and placeholders', () => {
  const edit = { key: ['APIPage', '&Pastebin Service', '', false],
    before: { values: ['(&P)在线剪贴板服务'], unfinished: false }, after: ['剪贴板 <服务> (&P)'] };
  const actual = classic.match(/<source>&amp;Pastebin Service<\/source>\s*<translation>([^<]+)<\/translation>/);
  assert.ok(actual);
  edit.before.values = [actual[1].replaceAll('&amp;', '&')];
  const updated = patchClassic(classic, [edit]);
  const expected = actual[0].replace(actual[1], '剪贴板 &lt;服务&gt; (&amp;P)');
  assert.equal(updated, classic.replace(actual[0], expected));
  assert.equal(patchClassic(updated, [{ ...edit, before: { values: edit.after, unfinished: false } }]), updated);
  assert.throws(() => patchClassic(updated, [edit]), { status: 409 });
});

test('Neo editing keeps nested keys and rejects placeholder loss and unknown keys', () => {
  const english = { menu: { welcome: 'Hello, {name}' } };
  assert.equal(JSON.parse(patchNeo(originalJSON, [english], [change])).menu.welcome, '欢迎，{name}');
  assert.throws(() => patchNeo(originalJSON, [english], [{ ...change, after: ['欢迎'] }]), { status: 422 });
  assert.throws(() => parseSubmission({ project: 'neo', locale: 'zh-CN', id, edits: [
    { ...change, key: ['__proto__', 'welcome'] },
  ] }), { status: 422 });
});

test('OAuth validates state and PKCE, and submits via the user fork with retry safety', async t => {
  let verifier;
  let forkExists = false;
  let ref;
  let translated;
  let writes = 0;
  let pull;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(init.redirect, 'manual');
    if (pathname === '/login/oauth/access_token') {
      verifier = init.body.get('code_verifier');
      assert.equal(init.body.get('client_secret'), 'oauth-secret');
      return Response.json({ access_token: 'contributor-token', scope: 'public_repo' });
    }
    assert.equal(init.headers.Authorization, 'Bearer contributor-token');
    assert.equal(new URL(url).hostname, 'api.github.com');
    if (pathname === '/user') return Response.json({ id: 42, login: 'contributor' });
    if (pathname === upstream) return Response.json({ id: 12, name: 'LunaLauncher-Translations' });
    if (pathname === upstream + '/git/ref/heads/main') return Response.json({ object: { sha: base } });
    if (pathname === upstream + '/contents/neo/en-US.json') return new Response('{"menu":{"welcome":"Welcome, {name}"}}');
    if (pathname === upstream + '/contents/neo/zh-CN.json') {
      assert.equal(searchParams.get('ref'), base);
      return new Response(originalJSON);
    }
    const identity = { full_name: 'contributor/LunaLauncher-Translations', fork: true, private: false,
      owner: { login: 'contributor' }, parent: { id: 12 } };
    if (pathname === fork) return forkExists ? Response.json(identity) : new Response(null, { status: 404 });
    if (pathname === upstream + '/forks') {
      assert.equal(init.method, 'POST');
      forkExists = true;
      return Response.json(identity);
    }
    if (pathname === fork + '/git/ref/heads/' + branch) {
      return ref ? Response.json({ object: { sha: ref } }) : new Response(null, { status: 404 });
    }
    if (pathname === fork + '/git/refs') {
      assert.deepEqual(JSON.parse(init.body), { ref: 'refs/heads/' + branch, sha: base });
      ref = base;
      return Response.json({ object: { sha: ref } });
    }
    if (pathname === fork + '/contents/neo/zh-CN.json') {
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body);
        assert.equal(body.branch, branch);
        assert.equal(body.sha, 'file-sha');
        translated = Buffer.from(body.content, 'base64').toString('utf8');
        ref = commit;
        writes++;
        return Response.json({});
      }
      if (init.headers.Accept === 'application/vnd.github.raw+json') return new Response(translated ?? originalJSON);
      return Response.json({ sha: 'file-sha' });
    }
    if (pathname === upstream + '/pulls') {
      if (init.method === 'GET') return Response.json(pull ? [pull] : []);
      assert.equal(JSON.parse(init.body).head, 'contributor:' + branch);
      pull = { number: 8, html_url: 'https://github.com/ProjectLuna-org/LunaLauncher-Translations/pull/8' };
      return Response.json(pull);
    }
    assert.fail(`Unexpected GitHub request ${pathname}`);
  });

  assert.deepEqual(await (await invoke('/api/session', {}, {})).json(), { enabled: false, user: null });
  const start = await invoke('/api/auth/login?project=neo&locale=zh-CN');
  const cookie = start.headers.getSetCookie()[0].split(';')[0];
  assert.match(start.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
  const authorize = new URL(start.headers.get('Location')).searchParams;
  assert.equal(authorize.get('scope'), 'public_repo');
  assert.equal(authorize.get('code_challenge_method'), 'S256');
  const rejected = await invoke('/api/auth/callback?code=code&state=wrong', { cookies: cookie });
  assert.equal(rejected.headers.get('Location'), '/?auth=expired');
  const finish = await invoke('/api/auth/callback?code=code&state=' + authorize.get('state'), { cookies: cookie });
  assert.equal(finish.headers.get('Location'), '/?project=neo&locale=zh-CN');
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  assert.equal(challenge, authorize.get('code_challenge'));
  const session = finish.headers.getSetCookie()[1].split(';')[0];
  assert.ok(!session.includes('contributor-token'));
  assert.deepEqual(await (await invoke('/api/session', { cookies: session })).json(),
    { enabled: true, user: { login: 'contributor', id: 42 } });
  const body = { project: 'neo', locale: 'zh-CN', id, edits: [change] };
  assert.equal((await invoke('/api/submit', { origin: 'https://elsewhere.example', cookies: session, body })).status, 403);
  assert.equal((await invoke('/api/submit', { origin: site, body })).status, 401);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await invoke('/api/submit', { origin: site, cookies: session, body });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).number, 8);
  }
  assert.equal(writes, 1);
  assert.equal(JSON.parse(translated).menu.welcome, '欢迎，{name}');
});
