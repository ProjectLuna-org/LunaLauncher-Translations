// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseSubmission, patchClassic, patchNeo, validLanguage } from '../server/catalog.js';
import { catalogType, translationDiff } from '../server/translation-diff.js';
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

test('PRs and discussion are public, and review checks current write access and revisions', async t => {
  const pr = { number: 4, title: 'Translate Classic UI into zh', user: { login: 'author', id: 100 },
    state: 'open', draft: false, base: { sha: base, ref: 'main' },
    head: { sha: commit, label: 'author:translations', ref: 'translations',
      repo: { full_name: 'contributor/LunaLauncher-Translations', private: false, default_branch: 'main' } },
    changed_files: 1 };
  let canPush = true;
  let reviewCount = 0;
  let mergeCount = 0;
  const credentials = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    credentials.push(init.headers?.Authorization);
    const { pathname } = new URL(url);
    if (pathname === '/login/oauth/access_token') return Response.json({ access_token: 'reviewer-token', scope: 'public_repo' });
    if (pathname === '/user') return Response.json({ id: 42, login: 'reviewer' });
    if (pathname === upstream) {
      assert.equal(init.headers.Authorization, 'Bearer reviewer-token');
      return Response.json({ permissions: { push: canPush }, allow_squash_merge: true });
    }
    if (pathname === upstream + '/pulls') {
      return Response.json([pr]);
    }
    if (pathname === upstream + '/pulls/4') return Response.json(pr);
    if (pathname === upstream + '/pulls/4/files') return Response.json([{ filename: 'classic/zh.ts', patch: '-old\n+new' }]);
    if (pathname === upstream + '/issues/4/comments') {
      if (init.method === 'POST') {
        assert.equal(init.headers.Authorization, 'Bearer reviewer-token');
        assert.deepEqual(JSON.parse(init.body), { body: 'New comment' });
        return Response.json({ id: 7, body: 'New comment' });
      }
      return Response.json([{ id: 1, body: 'Discussion' }]);
    }
    if (pathname === upstream + '/pulls/4/comments/2/replies') {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.Authorization, 'Bearer reviewer-token');
      assert.deepEqual(JSON.parse(init.body), { body: 'Thread reply' });
      return Response.json({ id: 8, body: 'Thread reply' });
    }
    if (pathname === upstream + `/compare/${base}...${commit}`) {
      return Response.json({ merge_base_commit: { sha: base } });
    }
    if (pathname === upstream + '/contents/classic/zh.ts') {
      const ref = new URL(url).searchParams.get('ref');
      assert.ok([base, commit].includes(ref));
      return new Response(`<TS><context><name>APIPage</name><message><source>Mirrors &amp; API</source><translation>${ref === base ? '' : '镜像和 API'}</translation></message></context></TS>`);
    }
    if (pathname === fork + '/contents/classic/zh.ts') {
      assert.equal(init.headers.Authorization, 'Bearer reviewer-token');
      return new Response('<TS><context><name>APIPage</name><message><source>Mirrors &amp; API</source><translation>镜像和 API</translation></message></context></TS>');
    }
    if (pathname === fork + '/git/commits/' + commit) return Response.json({ tree: { sha: 'tree' } });
    if (pathname === fork + '/git/trees') {
      const body = JSON.parse(init.body);
      assert.equal(body.base_tree, 'tree');
      assert.match(body.tree[0].content, /<translation>镜像与 API<\/translation>/);
      return Response.json({ sha: 'edited-tree' });
    }
    if (pathname === fork + '/git/commits') {
      assert.deepEqual(JSON.parse(init.body).parents, [commit]);
      return Response.json({ sha: 'edited-commit' });
    }
    if (pathname === fork + '/git/refs/heads/translations') {
      assert.equal(init.method, 'PATCH');
      assert.deepEqual(JSON.parse(init.body), { sha: 'edited-commit', force: false });
      return Response.json({});
    }
    if (new URL(url).hostname === 'raw.githubusercontent.com') {
      assert.equal(init.headers, undefined);
      const ref = pathname.split('/')[3];
      assert.ok([base, commit].includes(ref));
      return new Response(`<TS><context><name>APIPage</name><message><source>Mirrors &amp; API</source><translation>${ref === base ? '' : '镜像和 API'}</translation></message></context></TS>`);
    }
    if (pathname === upstream + '/pulls/4/comments') return Response.json([
      { id: 2, path: 'classic/zh.ts', body: 'Inline comment' },
      { id: 3, in_reply_to_id: 2, body: 'Inline reply' },
    ]);
    if (pathname === upstream + '/pulls/4/reviews') {
      if (init.method === 'GET') return Response.json([{ id: 4, body: 'Previous review', state: 'COMMENTED' }]);
      assert.equal(init.headers.Authorization, 'Bearer reviewer-token');
      assert.deepEqual(JSON.parse(init.body), { event: 'APPROVE', body: '', commit_id: commit });
      reviewCount++;
      return Response.json({ state: 'APPROVED' });
    }
    if (pathname === upstream + '/pulls/4/merge') {
      assert.equal(init.method, 'PUT');
      assert.equal(init.headers.Authorization, 'Bearer reviewer-token');
      assert.deepEqual(JSON.parse(init.body), { sha: commit, merge_method: 'squash' });
      mergeCount++;
      return Response.json({ merged: true, sha: base });
    }
    assert.fail('Unexpected GitHub request ' + pathname);
  });

  assert.equal((await (await invoke('/api/pulls')).json()).pulls[0].number, 4);
  assert.equal((await (await invoke('/api/pulls/4/files')).json()).files[0].patch, '-old\n+new');
  const { messages } = await (await invoke('/api/pulls/4/conversation')).json();
  assert.deepEqual(messages.map(message => message.kind), ['comment', 'review', 'inline']);
  assert.equal(messages[2].replies[0].body, 'Inline reply');
  const changes = await (await invoke('/api/pulls/4/translations?file=classic%2Fzh.ts')).json();
  assert.equal(changes.changes[0].source, 'Mirrors & API');
  assert.deepEqual(changes.changes[0].proposed.values, ['镜像和 API']);
  assert.ok(credentials.length && credentials.every(token => token === undefined));

  const start = await invoke('/api/auth/login?pr=4');
  const oauthState = new URL(start.headers.get('Location')).searchParams.get('state');
  const oauthCookie = start.headers.getSetCookie()[0].split(';')[0];
  const finish = await invoke('/api/auth/callback?code=code&state=' + oauthState, { cookies: oauthCookie });
  assert.equal(finish.headers.get('Location'), '/pulls/?pr=4');
  const cookie = finish.headers.getSetCookie()[1].split(';')[0];
  for (const route of ['/api/pulls', '/api/pulls/4', '/api/pulls/4/files', '/api/pulls/4/conversation',
    '/api/pulls/4/translations?file=classic%2Fzh.ts']) {
    credentials.length = 0;
    assert.equal((await invoke(route, { cookies: cookie })).status, 200);
    assert.ok(credentials.length && credentials.every(token => token === 'Bearer reviewer-token'));
  }
  assert.equal((await invoke('/api/pulls/4/comment', { body: { body: 'New comment' }, origin: site })).status, 401);
  const comment = (payload, origin = site) => invoke('/api/pulls/4/comment', { cookies: cookie, body: payload, origin });
  assert.equal((await comment({ body: 'New comment' }, 'https://elsewhere.example')).status, 403);
  assert.equal((await (await comment({ body: 'New comment' })).json()).id, 7);
  assert.equal((await (await comment({ body: 'Thread reply', thread: 2 })).json()).id, 8);
  const body = { event: 'APPROVE', head: commit, base };
  const submit = (options = {}, payload = body) => invoke('/api/pulls/4/review', { cookies: cookie, origin: site, body: payload, ...options });
  assert.equal((await submit({ cookies: null })).status, 401);
  assert.equal((await submit({ origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await (await invoke('/api/pulls/access', { cookies: cookie })).json()).canReview, true);
  canPush = false;
  assert.equal((await submit()).status, 403);
  canPush = true;
  pr.user.id = 42;
  assert.equal((await submit()).status, 403);
  pr.user.id = 100;
  assert.equal((await submit({}, { ...body, head: base })).status, 409);
  assert.equal((await submit({}, { ...body, event: 'REQUEST_CHANGES' })).status, 422);
  assert.equal(reviewCount, 0);
  assert.equal((await (await submit()).json()).state, 'APPROVED');
  assert.equal(reviewCount, 1);
  const merge = (options = {}, payload = { head: commit, base }) => invoke('/api/pulls/4/merge',
    { cookies: cookie, origin: site, body: payload, ...options });
  assert.equal((await merge()).status, 403);
  pr.user.id = 42;
  canPush = false;
  assert.equal((await merge()).status, 403);
  canPush = true;
  assert.equal((await merge({ origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await merge({}, { head: commit, base: commit })).status, 409);
  assert.equal(mergeCount, 0);
  assert.equal((await (await merge()).json()).merged, true);
  assert.equal(mergeCount, 1);
  const update = { file: 'classic/zh.ts', head: commit, edits: [
    { key: ['APIPage', 'Mirrors & API', '', false], before: changes.changes[0].proposed, after: ['镜像与 API'] },
  ] };
  const edit = (body = update) => invoke('/api/pulls/4/edit', { cookies: cookie, origin: site, body });
  assert.equal((await edit({ ...update, head: base })).status, 409);
  pr.user.id = 100;
  assert.equal((await edit()).status, 403);
  pr.user.id = 42;
  assert.equal((await (await edit()).json()).head, 'edited-commit');
});

test('translation diffs align nested NeoUI keys and keep Qt review state and plural forms', () => {
  const neo = translationDiff('neo', '{"screen":{"title":"旧","removed":"删"}}', '{"screen":{"title":"新","added":"增"}}',
    ['{"screen":{"title":"Title","removed":"Removed","added":"Added"}}']);
  assert.deepEqual(neo.map(row => [row.source, row.previous?.values[0], row.proposed?.values[0]]), [
    ['Title', '旧', '新'], ['Added', undefined, '增'], ['Removed', '删', undefined],
  ]);
  const ts = '<TS><context><name>Window</name><message numerus="yes"><source>%n files</source><comment>count</comment><translation type="unfinished"><numerusform>%n file</numerusform><numerusform>%n files</numerusform></translation></message></context></TS>';
  const [row] = translationDiff('classic', ts, ts.replace(' type="unfinished"', ''));
  assert.equal(row.note, 'count');
  assert.equal(row.plural, true);
  assert.equal(row.previous.unfinished, true);
  assert.equal(row.proposed.unfinished, false);
  assert.deepEqual(row.proposed.values, ['%n file', '%n files']);
});

test('Installer project supports flat dotted keys, placeholders, and PR diffs', () => {
  assert.equal(validLanguage('installer', 'ru-RU'), true);
  assert.equal(validLanguage('installer', 'zh-CN'), true);
  assert.equal(catalogType('installer/ru-RU.json'), 'installer');
  const edit = {
    key: ['progress.installed'],
    before: { values: [null], unfinished: false },
    after: ['Установлено файлов: {count}.'],
  };
  parseSubmission({ project: 'installer', locale: 'ru-RU', id, edits: [edit] });
  const ref = { 'progress.installed': 'Installed {count} files.' };
  const patched = patchNeo('{}\n', [ref], [edit]);
  assert.equal(JSON.parse(patched)['progress.installed'], 'Установлено файлов: {count}.');
  assert.throws(() => patchNeo('{}\n', [ref], [{ ...edit, after: ['Установлено файлов.'] }]), { status: 422 });
  const diff = translationDiff('installer', '{}', patched, [JSON.stringify(ref)]);
  assert.equal(diff.length, 1);
  assert.equal(diff[0].group, 'progress');
  assert.equal(diff[0].source, 'Installed {count} files.');
  assert.deepEqual(diff[0].proposed.values, ['Установлено файлов: {count}.']);
});
