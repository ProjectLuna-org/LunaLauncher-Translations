// SPDX-License-Identifier: MPL-2.0
import { InputError } from './catalog.js';
import { github, upstream } from './github.js';

const repository = '/repos/' + upstream;
const events = new Set(['APPROVE', 'REQUEST_CHANGES']);
const githubPR = number => `https://github.com/${upstream}/pull/${number}`;
const revision = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

async function pull(number, token) {
  const pr = await github(token, `${repository}/pulls/${number}`, { missing: true });
  if (!pr) throw new InputError('找不到这个 PR。', 404);
  return pr;
}

function summarize(pr) {
  return { number: pr.number, title: pr.title, author: pr.user?.login, authorID: pr.user?.id,
    state: pr.merged_at ? 'merged' : pr.state, draft: pr.draft, createdAt: pr.created_at,
    updatedAt: pr.updated_at, url: githubPR(pr.number) };
}

export async function listPulls(query) {
  const state = query.get('state') ?? 'open';
  const page = Number(query.get('page') ?? '1');
  if (!['open', 'closed', 'all'].includes(state) || !Number.isSafeInteger(page) || page < 1) {
    throw new InputError('PR 清单参数无效。', 400);
  }
  const results = await github(null, `${repository}/pulls?state=${state}&sort=updated&direction=desc&per_page=25&page=${page}`);
  return { pulls: results.map(summarize), hasNext: results.length === 25 };
}

export async function pullDetails(number) {
  const pr = await pull(number);
  return { ...summarize(pr), body: pr.body, head: pr.head.sha, headBranch: pr.head.label,
    baseBranch: pr.base.ref, files: pr.changed_files, additions: pr.additions, deletions: pr.deletions };
}

async function collect(endpoint, maxPages) {
  const items = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await github(null, `${endpoint}?per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) return { items, partial: false };
  }
  return { items, partial: true };
}

function message(item, kind) {
  return { id: item.id, kind, author: item.user?.login, body: item.body,
    date: item.submitted_at ?? item.created_at, url: item.html_url };
}

export async function conversation(number) {
  const [comments, reviews, inline] = await Promise.all([
    collect(`${repository}/issues/${number}/comments`, 10),
    collect(`${repository}/pulls/${number}/reviews`, 10),
    collect(`${repository}/pulls/${number}/comments`, 10),
  ]);
  const threads = new Map();
  for (const item of inline.items) {
    const thread = item.in_reply_to_id ?? item.id;
    if (!threads.has(thread)) threads.set(thread, []);
    threads.get(thread).push({ ...message(item, 'inline'), path: item.path,
      line: item.line ?? item.original_line, hunk: item.diff_hunk, reply: Boolean(item.in_reply_to_id) });
  }
  const messages = [
    ...comments.items.map(item => message(item, 'comment')),
    ...reviews.items.filter(item => item.state !== 'PENDING').map(item => ({
      ...message(item, 'review'), state: item.state,
    })),
    ...Array.from(threads.values(), items => {
      const root = items.find(item => !item.reply) ?? items[0];
      return { ...root, replies: items.filter(item => item !== root) };
    }),
  ];
  messages.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  return { messages, partial: comments.partial || reviews.partial || inline.partial };
}

export async function pullFiles(number) {
  const pr = await pull(number);
  const { items, partial } = await collect(`${repository}/pulls/${number}/files`, 30);
  const current = await pull(number);
  if (current.head.sha !== pr.head.sha || current.base.sha !== pr.base.sha) {
    throw new InputError('PR 在加载时有更新，请刷新页面。', 409);
  }
  return { head: pr.head.sha, base: pr.base.sha, partial: partial || items.length < pr.changed_files,
    files: items.map(file => ({ name: file.filename, status: file.status, additions: file.additions,
      deletions: file.deletions, patch: file.patch })) };
}

async function mayReview(session) {
  if (!session) return false;
  const repo = await github(session.token, repository);
  return repo.permissions?.push === true;
}

export async function reviewerAccess(session) {
  return { canReview: await mayReview(session) };
}

export async function submitReview(session, number, payload) {
  if (!await mayReview(session)) throw new InputError('你的 GitHub 账户没有此仓库的写权限。', 403);
  const { event, body = '', head, base } = payload ?? {};
  if (!events.has(event) || !revision(head) || !revision(base) || typeof body !== 'string' || body.length > 10000
      || (event === 'REQUEST_CHANGES' && !body.trim())) {
    throw new InputError('审核内容无效。请求修改时请填写原因。', 422);
  }
  const pr = await pull(number, session.token);
  if (pr.user?.id === session.user.id) throw new InputError('自己的 PR 需要由其他维护者审核。', 403);
  if (pr.state !== 'open' || pr.draft) throw new InputError('此 PR 当前无法审核。', 409);
  if (pr.head.sha !== head || pr.base.sha !== base) throw new InputError('PR 已更新，请重新查看文件变更。', 409);
  const review = await github(session.token, `${repository}/pulls/${number}/reviews`, {
    method: 'POST', body: { event, body: body.trim(), commit_id: head },
  });
  return { state: review.state, url: review.html_url };
}

export async function mergeOwnPull(session, number, payload) {
  const { head, base } = payload ?? {};
  if (!revision(head) || !revision(base)) throw new InputError('请先查看文件变更。', 422);
  const repo = await github(session.token, repository);
  if (repo.permissions?.push !== true) throw new InputError('你的 GitHub 账户没有此仓库的写权限。', 403);
  const pr = await pull(number, session.token);
  if (pr.user?.id !== session.user.id) throw new InputError('此入口用于合并自己发起的 PR。', 403);
  if (pr.state !== 'open' || pr.draft) throw new InputError('此 PR 当前无法合并。', 409);
  if (pr.head.sha !== head || pr.base.sha !== base) throw new InputError('PR 已更新，请重新查看文件变更。', 409);
  const method = repo.allow_squash_merge ? 'squash' : repo.allow_merge_commit ? 'merge' : repo.allow_rebase_merge ? 'rebase' : null;
  if (!method) throw new InputError('仓库当前没有可用的 GitHub 合并方式。', 409);
  try {
    const result = await github(session.token, `${repository}/pulls/${number}/merge`, {
      method: 'PUT', body: { sha: head, merge_method: method },
    });
    if (!result.merged) throw new InputError('GitHub 未能合并此 PR，请查看检查和审核状态。', 409);
    return { merged: true, sha: result.sha };
  } catch (error) {
    if ([403, 405, 409, 422].includes(error.status)) {
      throw new InputError('GitHub 拒绝合并。请在 GitHub 检查分支规则、审核、构建状态或冲突。', 409);
    }
    throw error;
  }
}
