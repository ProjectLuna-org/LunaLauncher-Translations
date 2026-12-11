// SPDX-License-Identifier: MPL-2.0
import { InputError, parseSubmission } from '../../server/catalog.js';
import { github, submitTranslation } from '../../server/github.js';
import { callback, clearSession, configured, login, readSession } from '../../server/oauth.js';
import { conversation, listPulls, mergeOwnPull, pullDetails, pullFiles, reviewerAccess, submitReview } from '../../server/pulls.js';

function json(value, status = 200, additional = {}) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...additional } });
}

async function pullRequestRoute(request, env, url) {
  const match = /^\/api\/pulls\/([1-9][0-9]{0,8})(?:\/(conversation|files|review|merge))?$/.exec(url.pathname);
  const isList = url.pathname === '/api/pulls';
  const isAccess = url.pathname === '/api/pulls/access';
  if (!match && !isList && !isAccess) return json({ error: '页面不存在。' }, 404);
  const number = Number(match?.[1]);
  const section = match?.[2];
  const review = section === 'review';
  const write = review || section === 'merge';
  try {
    if (write || isAccess) {
      if (request.method !== (write ? 'POST' : 'GET')) return json({ error: '请求方式无效。' }, 405);
      if (url.origin !== env.SITE_ORIGIN || (write && request.headers.get('Origin') !== url.origin)) {
        return json({ error: '当前页面来源无法提交请求。' }, 403);
      }
      const session = await readSession(env, request);
      if (isAccess) return json(await reviewerAccess(session));
      if (!session) return json({ error: '请先登录 GitHub。' }, 401);
      if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
        return json({ error: '请求格式无效。' }, 415);
      }
      let payload;
      try {
        const stream = request.body?.getReader();
        const decoder = new TextDecoder();
        let length = 0;
        let text = '';
        for (;;) {
          const { value, done } = await stream.read();
          if (done) break;
          length += value.byteLength;
          if (length > 65536) {
            await stream.cancel();
            return json({ error: '提交的内容太长。' }, 413);
          }
          text += decoder.decode(value, { stream: true });
        }
        payload = JSON.parse(text + decoder.decode());
      }
      catch { return json({ error: '无法读取审核内容。' }, 400); }
      const result = await (review ? submitReview : mergeOwnPull)(session, number, payload);
      const paths = [`/api/pulls/${number}/conversation`];
      if (!review) paths.push(`/api/pulls/${number}`, '/api/pulls?state=open&page=1', '/api/pulls?state=closed&page=1', '/api/pulls?state=all&page=1');
      await Promise.allSettled(paths.map(path => globalThis.caches?.default?.delete(new URL(path, url.origin).href)));
      return json(result);
    }
    if (request.method !== 'GET') return json({ error: '请求方式无效。' }, 405);
    // Only public GitHub data is cached, with a short lifetime for recent discussions.
    const cacheURL = new URL(url.pathname, url.origin);
    if (isList) {
      cacheURL.searchParams.set('state', url.searchParams.get('state') ?? 'open');
      cacheURL.searchParams.set('page', String(Number(url.searchParams.get('page') ?? '1')));
    }
    const cache = globalThis.caches?.default;
    const cached = await cache?.match(cacheURL.href);
    if (cached) return cached;
    const load = { conversation, files: pullFiles }[section] ?? pullDetails;
    const value = isList ? await listPulls(url.searchParams) : await load(number);
    const response = json(value, 200, { 'Cache-Control': 'public, max-age=20' });
    if (cache) {
      try { await cache.put(cacheURL.href, response.clone()); } catch {}
    }
    return response;
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, error.status);
    if (error.status === 401) return json({ error: 'GitHub 授权已失效，请重新登录。' }, 401,
      { 'Set-Cookie': clearSession(request) });
    if (error.status === 404) return json({ error: '找不到这个 PR。' }, 404);
    if (review && error.status === 422) return json({ error: 'GitHub 未接受审核，请刷新或在 GitHub 上查看。' }, 422);
    if ([403, 429].includes(error.status)) return json({ error: '暂时无法访问 GitHub，请稍后重试。' }, 503);
    console.error('GitHub PR request failed', error.status ?? error.name);
    return json({ error: '暂时无法读取或提交 PR，请稍后重试。' }, 502);
  }
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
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
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) {
      return json({ error: '请求格式无效。' }, 415);
    }
    let payload;
    try {
      const reader = request.body.getReader();
      const decoder = new TextDecoder();
      let raw = '';
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 262144) {
          await reader.cancel();
          return json({ error: '一次提交的译文太长。' }, 413);
        }
        raw += decoder.decode(value, { stream: true });
      }
      payload = JSON.parse(raw + decoder.decode());
    } catch {
      return json({ error: '无法读取投稿。' }, 400);
    }
    try {
      return json(await submitTranslation(session, parseSubmission(payload)));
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
