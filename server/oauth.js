// SPDX-License-Identifier: MPL-2.0
const bytes = new TextEncoder();
const decoder = new TextDecoder();
const sessionCookie = 'luna_session';
const stateCookie = 'luna_oauth';
const sessionAge = 60 * 60 * 8;

function base64(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function unbase64(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
}

export function configured(env) {
  return Boolean(env.SITE_ORIGIN && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && /^[\da-fA-F]{64}$/.test(env.SESSION_KEY ?? ''));
}

function cookie(request, name) {
  return request.headers.get('Cookie')?.split(/;\s*/).find(item => item.startsWith(name + '='))?.slice(name.length + 1);
}

async function key(env) {
  const raw = Uint8Array.from(env.SESSION_KEY.match(/../g), pair => parseInt(pair, 16));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function seal(env, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes.encode(name) },
    await key(env), bytes.encode(JSON.stringify(value)));
  return base64(iv) + '.' + base64(payload);
}

async function open(env, request, name) {
  const token = cookie(request, name);
  if (!configured(env) || !token) return null;
  try {
    const [iv, payload] = token.split('.').map(unbase64);
    const decoded = JSON.parse(decoder.decode(await crypto.subtle.decrypt({
      name: 'AES-GCM', iv, additionalData: bytes.encode(name),
    }, await key(env), payload)));
    return decoded.expiry > Date.now() ? decoded : null;
  } catch {
    return null;
  }
}

function setCookie(request, name, value, age) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
}

function redirect(location, ...cookies) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 302, headers });
}

function callbackURL(env) {
  return new URL('/api/auth/callback', env.SITE_ORIGIN).href;
}

export function readSession(env, request) {
  return open(env, request, sessionCookie);
}

export function clearSession(request) {
  return setCookie(request, sessionCookie, '', 0);
}

export async function login(env, request) {
  if (!configured(env)) return redirect('/?auth=unavailable');
  const url = new URL(request.url);
  if (url.origin !== env.SITE_ORIGIN) return redirect(new URL(url.pathname + url.search, env.SITE_ORIGIN).href);
  const state = base64(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = base64(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64(await crypto.subtle.digest('SHA-256', bytes.encode(verifier)));
  const project = url.searchParams.get('project');
  const locale = url.searchParams.get('locale');
  const reviewPR = url.searchParams.get('pr');
  const reviewTab = url.searchParams.get('tab');
  const query = new URLSearchParams();
  if (['classic', 'neo', 'installer'].includes(project)) query.set('project', project);
  if (locale && /^[a-zA-Z0-9_@-]{1,30}$/.test(locale)) query.set('locale', locale);
  let returnTo = query.size ? '/?' + query : '/';
  if (/^[1-9][0-9]{0,8}$/.test(reviewPR ?? '')) {
    returnTo = '/pulls/?pr=' + reviewPR;
    if (reviewTab === 'discussion' || reviewTab === 'diff') returnTo += '&tab=' + reviewTab;
  } else if (url.searchParams.get('view') === 'pulls') {
    returnTo = '/pulls/';
  }
  const value = await seal(env, stateCookie, { state, verifier, returnTo, expiry: Date.now() + 600000 });
  const authorize = new URL('https://github.com/login/oauth/authorize');
  authorize.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID, redirect_uri: callbackURL(env), scope: 'public_repo',
    state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  return redirect(authorize.href, setCookie(request, stateCookie, value, 600));
}

export async function callback(env, request, getIdentity) {
  const clear = setCookie(request, stateCookie, '', 0);
  const url = new URL(request.url);
  const expected = await open(env, request, stateCookie);
  if (!expected || url.origin !== env.SITE_ORIGIN || url.searchParams.get('state') !== expected.state) {
    return redirect('/?auth=expired', clear);
  }
  const code = url.searchParams.get('code');
  const failed = reason => {
    const target = new URL(expected.returnTo, env.SITE_ORIGIN);
    target.searchParams.set('auth', reason);
    return redirect(target.pathname + target.search, clear);
  };
  if (!code) return failed('denied');

  let stage = 'exchange';
  try {
    const response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'LunaLauncher-Translations' },
      body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET,
        code, code_verifier: expected.verifier, redirect_uri: callbackURL(env) }),
      redirect: 'manual',
    });
    if (!response.headers.get('Content-Type')?.includes('application/json')) {
      console.warn('GitHub OAuth received non-JSON', response.status,
        response.headers.get('Location') ? 'redirect' : 'no redirect');
      return failed('exchange');
    }
    const { access_token: token, scope, error } = await response.json();
    if (!response.ok || typeof token !== 'string' || !token) {
      if (error === 'bad_verification_code') return failed('expired');
      if (error === 'access_denied') return failed('denied');
      console.warn('GitHub OAuth exchange rejected', response.status,
        ['incorrect_client_credentials', 'redirect_uri_mismatch', 'incorrect_code_verifier'].includes(error) ? error : 'other');
      return failed('exchange');
    }
    if (typeof scope !== 'string' || !scope.split(/[ ,]+/).some(value => ['public_repo', 'repo'].includes(value))) return failed('denied');

    stage = 'identity';
    const user = await getIdentity(token);
    if (typeof user?.login !== 'string' || !Number.isSafeInteger(user.id)) throw new Error('Invalid GitHub user');
    stage = 'session';
    const value = await seal(env, sessionCookie, { token, user: { login: user.login, id: user.id },
      expiry: Date.now() + sessionAge * 1000 });
    return redirect(expected.returnTo, clear, setCookie(request, sessionCookie, value, sessionAge));
  } catch (error) {
    console.warn('GitHub OAuth callback failed', stage, Number.isInteger(error.status) ? error.status : error.name);
    return failed(stage);
  }
}
