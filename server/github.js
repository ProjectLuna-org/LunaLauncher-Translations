// SPDX-License-Identifier: MPL-2.0
import { InputError, patchClassic, patchNeo } from './catalog.js';

export const upstream = 'ProjectLuna-org/LunaLauncher-Translations';
const main = 'main';
const apiURL = 'https://api.github.com';

class GitHubError extends Error {
  constructor(status) {
    super(`GitHub HTTP ${status}`);
    this.status = status;
  }
}

export async function github(token, path, { method = 'GET', body, raw = false, missing = false } = {}) {
  const response = await fetch(apiURL + path, {
    method,
    headers: {
      Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      'Content-Type': 'application/json',
      'User-Agent': 'LunaLauncher-Translations',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Cloudflare Workers supports manual redirects. Reject 3xx below so the token stays on api.github.com.
    redirect: 'manual',
  });
  if (response.status === 404 && missing) return null;
  if (!response.ok) throw new GitHubError(response.status);
  return raw ? response.text() : response.json();
}

async function findFork(token, login) {
  const upstreamInfo = await github(token, `/repos/${upstream}`);
  const path = `/repos/${login}/${upstreamInfo.name}`;
  let fork = await github(token, path, { missing: true });
  if (!fork) fork = await github(token, `/repos/${upstream}/forks`, {
    method: 'POST', body: { default_branch_only: true },
  });
  if (!fork?.parent) {
    for (let attempt = 0; attempt < 5 && !fork?.parent; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      fork = await github(token, path, { missing: true });
    }
  }
  if (!fork) throw new InputError('GitHub 正在创建 fork，请稍后重试。', 503);
  if (!fork.fork || fork.private || fork.parent?.id !== upstreamInfo.id || fork.owner.login !== login) {
    throw new InputError('你的 GitHub 账户已有同名仓库，或该 fork 尚未就绪。请检查 fork 后重试。', 409);
  }
  return fork.full_name;
}

async function openPr(token, login, branch, title) {
  const endpoint = `/repos/${upstream}/pulls`;
  const find = async () => {
    const query = new URLSearchParams({ head: `${login}:${branch}`, base: main, state: 'all' });
    const [existing] = await github(token, `${endpoint}?${query}`);
    return existing;
  };
  let existing = await find();
  if (existing) return existing;
  try {
    return await github(token, endpoint, { method: 'POST', body: {
      title, head: `${login}:${branch}`, base: main,
      body: '由 Luna 翻译工作台提交，译文欢迎审阅。',
    } });
  } catch (error) {
    if (error.status === 422) existing = await find();
    if (existing) return existing;
    throw error;
  }
}

const projectTitles = { classic: 'Classic UI', neo: 'NeoUI', installer: 'Installer' };

export async function submitTranslation(session, submission) {
  const { token, user: { login } } = session;
  const { project, locale, id, edits } = submission;
  const target = project === 'classic' ? `classic/${locale}.ts` : `${project}/${locale}.json`;
  const branch = `luna-translation/${project}-${locale}/${id}`;
  const title = `Translate ${projectTitles[project] ?? project} into ${locale}`;
  const baseRef = await github(token, `/repos/${upstream}/git/ref/heads/${main}`);
  const base = baseRef.object.sha;
  const path = `/repos/${upstream}/contents/`;
  const atBase = `?ref=${base}`;
  const raw = name => github(token, path + name + atBase, { raw: true, missing: true });
  const source = await raw(target);
  if (source === null || target === 'classic/template.ts') throw new InputError('该语言文件已移动或删除。', 409);
  const translations = project === 'classic' ? patchClassic(source, edits)
    : patchNeo(source, (await Promise.all([raw(`${project}/en-US.json`), raw(`${project}/zh-CN.json`)])).map(JSON.parse), edits);
  if (translations === source) throw new InputError('译文没有变化。');

  const fork = await findFork(token, login);
  const forkAPI = `/repos/${fork}`;
  let ref = await github(token, `${forkAPI}/git/ref/heads/${branch}`, { missing: true });
  if (!ref) {
    try {
      ref = await github(token, `${forkAPI}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: base } });
    } catch (error) {
      if (error.status !== 422) throw error;
      ref = await github(token, `${forkAPI}/git/ref/heads/${branch}`, { missing: true });
      if (!ref) throw new InputError('fork 尚未同步到最新版本，请稍后重试。', 503);
    }
  }
  const refSha = ref.object.sha;
  const current = await github(token, `${forkAPI}/contents/${target}?ref=${refSha}`, { raw: true });
  if (current !== translations) {
    if (refSha !== base) throw new InputError('投稿分支已变更，请保存新草稿后重试。', 409);
    const metadata = await github(token, `${forkAPI}/contents/${target}?ref=${refSha}`);
    const binary = new TextEncoder().encode(translations);
    let encoded = '';
    for (let index = 0; index < binary.length; index += 16384) {
      encoded += String.fromCharCode(...binary.subarray(index, index + 16384));
    }
    await github(token, `${forkAPI}/contents/${target}`, { method: 'PUT', body: {
      message: title, content: btoa(encoded), sha: metadata.sha, branch,
    } });
  }
  const pr = await openPr(token, login, branch, title);
  return { number: pr.number, url: pr.html_url };
}
