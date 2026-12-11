// SPDX-License-Identifier: MPL-2.0
import { InputError, parseSubmission } from '../../server/catalog.js';
import { github, submitTranslation } from '../../server/github.js';
import { callback, clearSession, configured, login, readSession } from '../../server/oauth.js';
import { conversation, editPullTranslations, listPulls, mergeOwnPull, pullDetails, pullFiles, pullTranslations, reviewerAccess,
  submitComment, submitReview } from '../../server/pulls.js';
import { loadDrafts, markMerge, recordSubmission, storeDraft, translationActivity } from '../../server/drafts.js';

function json(value, status = 200, additional = {}) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...additional } });
}

async function readJSON(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
    throw new InputError('请求格式无效。', 415);
  }
  let bytes = 0;
  let text = '';
  const stream = request.body?.getReader();
  const decoder = new TextDecoder();
  if (!stream) throw new InputError('缺少提交内容。', 400);
  for (;;) {
    const { value, done } = await stream.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 262144) {
      await stream.cancel();
      throw new InputError('提交的内容太长。', 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode()); }
  catch { throw new InputError('无法读取提交的内容。', 400); }
}

async function pullRequestRoute(request, env, url) {
  const match = /^\/api\/pulls\/([1-9][0-9]{0,8})(?:\/(conversation|files|translations|review|merge|comment|edit))?$/.exec(url.pathname);
  const isList = url.pathname === '/api/pulls';
  const isAccess = url.pathname === '/api/pulls/access';
  if (!match && !isList && !isAccess) return json({ error: '页面不存在。' }, 404);
  const number = Number(match?.[1]);
  const section = match?.[2];
  const review = section === 'review';
  const writeAction = { review: submitReview, merge: mergeOwnPull, comment: submitComment, edit: editPullTranslations }[section];
  const write = Boolean(writeAction);
  try {
    if (write || isAccess) {
      if (request.method !== (write ? 'POST' : 'GET')) return json({ error: '请求方式无效。' }, 405);
      if (url.origin !== env.SITE_ORIGIN || (write && request.headers.get('Origin') !== url.origin)) {
        return json({ error: '当前页面来源无法提交请求。' }, 403);
      }
      const session = await readSession(env, request);
      if (isAccess) return json(await reviewerAccess(session));
      if (!session) return json({ error: '请先登录 GitHub。' }, 401);
      const payload = await readJSON(request);
      const result = await writeAction(session, number, payload);
      const paths = [`/api/pulls/${number}/conversation`];
      if (section === 'merge') {
        try { await markMerge(env.DRAFTS, number, result.sha); } catch { console.warn('Could not record merge in D1'); }
        paths.push(`/api/pulls/${number}`, '/api/pulls?state=open&page=1', '/api/pulls?state=closed&page=1', '/api/pulls?state=all&page=1');
      }
      if (section === 'edit') paths.push(`/api/pulls/${number}`, `/api/pulls/${number}/files`,
        `/api/pulls/${number}/translations?` + new URLSearchParams({ file: payload.file }));
      await Promise.allSettled(paths.map(path => globalThis.caches?.default?.delete(new URL(path, url.origin).href)));
      return json(result);
    }
    if (request.method !== 'GET') return json({ error: '请求方式无效。' }, 405);
    const session = url.origin === env.SITE_ORIGIN ? await readSession(env, request) : null;
    const file = url.searchParams.get('file');
    const load = { conversation, files: pullFiles, translations: pullTranslations }[section] ?? pullDetails;
    const read = token => isList ? listPulls(url.searchParams, token) : load(number, token, file);
    if (session) return json(await read(session.token));
    // Signed-out requests share a short-lived cache of public GitHub data.
    const cacheURL = new URL(url.pathname, url.origin);
    if (isList) {
      cacheURL.searchParams.set('state', url.searchParams.get('state') ?? 'open');
      cacheURL.searchParams.set('page', String(Number(url.searchParams.get('page') ?? '1')));
    }
    if (section === 'translations' && file) cacheURL.searchParams.set('file', file);
    const cache = globalThis.caches?.default;
    const cached = await cache?.match(cacheURL.href);
    const response = cached ?? json(await read(null), 200, { 'Cache-Control': 'public, max-age=20' });
    if (!cached && cache) {
      try { await cache.put(cacheURL.href, response.clone()); } catch {}
    }
    return new Response(response.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, error.status);
    if (error.status === 401) return json({ error: 'GitHub 授权已失效，请重新登录。' }, 401,
      { 'Set-Cookie': clearSession(request) });
    if (error.status === 404) return json({ error: '找不到这个 PR。' }, 404);
    if (review && error.status === 422) return json({ error: 'GitHub 未接受审核，请刷新或在 GitHub 上查看。' }, 422);
    if (section === 'comment' && [403, 422].includes(error.status)) {
      return json({ error: 'GitHub 未接受评论。请检查讨论是否锁定，或在 GitHub 上查看。' }, error.status);
    }
    if ([403, 429].includes(error.status)) return json({ error: '暂时无法访问 GitHub，请稍后重试。' }, 503);
    console.error('GitHub PR request failed', error.status ?? error.name);
    return json({ error: '暂时无法读取或提交 PR，请稍后重试。' }, 502);
  }
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  if (url.pathname === '/api/drafts' || url.pathname === '/api/translation-activity') {
    if (!env.DRAFTS) return json({ error: '云端草稿服务暂不可用。' }, 503);
    const session = url.origin === env.SITE_ORIGIN ? await readSession(env, request) : null;
    try {
      if (url.pathname === '/api/translation-activity' && request.method === 'GET') {
        return json(await translationActivity(env.DRAFTS, url, url.searchParams.get('project'), url.searchParams.get('locale'), session));
      }
      if (url.pathname !== '/api/drafts' || !['GET', 'POST'].includes(request.method)) return json({ error: '请求方式无效。' }, 405);
      if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) {
        return json({ error: '当前页面来源无法提交请求。' }, 403);
      }
      if (!session) return json({ error: '请先登录 GitHub。' }, 401);
      return json(request.method === 'GET' ? await loadDrafts(env.DRAFTS, session.user)
        : await storeDraft(env.DRAFTS, session.user, await readJSON(request)));
    } catch (error) {
      if (error instanceof InputError) return json({ error: error.message }, error.status);
      console.error('Cloudflare draft request failed', error.name);
      return json({ error: '无法读取或保存云端翻译记录。' }, 503);
    }
  }
  if (url.pathname === '/api/pulls' || url.pathname.startsWith('/api/pulls/')) {
    return pullRequestRoute(request, env, url);
  }
  if (request.method === 'GET') {
    if (url.pathname === '/api/auth/login') return login(env, request);
    if (url.pathname === '/api/auth/callback') return callback(env, request, token => github(token, '/user'));
    if (url.pathname === '/api/session') {
      const enabled = configured(env) && url.origin === env.SITE_ORIGIN;
      const session = enabled ? await readSession(env, request) : null;
      return json({ enabled, user: session?.user ?? null });
    }
  }
  if (request.method === 'POST' && ['/api/auth/logout', '/api/submit'].includes(url.pathname)) {
    if (request.headers.get('Origin') !== url.origin || url.origin !== env.SITE_ORIGIN) {
      return json({ error: '当前页面来源无法提交请求。' }, 403);
    }
    if (url.pathname === '/api/auth/logout') return json({ user: null }, 200, { 'Set-Cookie': clearSession(request) });
    const session = await readSession(env, request);
    if (!session) return json({ error: '请先登录 GitHub。' }, 401);
    try {
      const payload = await readJSON(request);
      const submission = parseSubmission(payload);
      const pr = await submitTranslation(session, submission);
      try { await recordSubmission(env.DRAFTS, session, submission, pr, payload.draftRevision); }
      catch { return json({ ...pr, recorded: false }); }
      return json(pr);
    } catch (error) {
      if (error instanceof InputError) return json({ error: error.message }, error.status);
      if (error.status === 401) return json({ error: 'GitHub 授权已失效，请重新登录。' }, 401,
        { 'Set-Cookie': clearSession(request) });
      if ([403, 429].includes(error.status)) {
        return json({ error: 'GitHub 拒绝了请求。请检查授权范围，或稍后重试。' }, 503);
      }
      console.error('GitHub submission failed', error.status ?? error.name);
      return json({ error: '提交至 GitHub 失败，草稿已保留。' }, 502);
    }
  }
  return json({ error: '页面不存在。' }, 404);
}
