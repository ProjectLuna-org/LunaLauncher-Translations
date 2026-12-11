// SPDX-License-Identifier: MPL-2.0
import { InputError, parseSubmission } from '../../server/catalog.js';
import { github, submitTranslation } from '../../server/github.js';
import { callback, clearSession, configured, login, readSession } from '../../server/oauth.js';

function json(value, status = 200, additional = {}) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...additional } });
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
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
