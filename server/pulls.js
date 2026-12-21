// SPDX-License-Identifier: MPL-2.0
import { InputError, parseSubmission, patchClassic, patchNeo } from './catalog.js';
import { github, upstream } from './github.js';
import { catalogType, translationDiff } from './translation-diff.js';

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

export async function listPulls(query, token) {
  const state = query.get('state') ?? 'open';
  const page = Number(query.get('page') ?? '1');
  if (!['open', 'closed', 'all'].includes(state) || !Number.isSafeInteger(page) || page < 1) {
    throw new InputError('PR 清单参数无效。', 400);
  }
  const results = await github(token, `${repository}/pulls?state=${state}&sort=updated&direction=desc&per_page=25&page=${page}`);
  return { pulls: results.map(summarize), hasNext: results.length === 25 };
}

export async function pullDetails(number, token) {
  const pr = await pull(number, token);
  const proposal = editableHead(pr);
  const canEdit = Boolean(token && proposal && (
    proposal.repo === upstream || pr.maintainer_can_modify) && (await github(token, repository)).permissions?.push);
  return { ...summarize(pr), body: pr.body, head: pr.head.sha, base: pr.base.sha, headBranch: pr.head.label,
    baseBranch: pr.base.ref, files: pr.changed_files, additions: pr.additions, deletions: pr.deletions,
    editableByAuthor: Boolean(proposal), canEdit };
}

async function collect(endpoint, maxPages, token) {
  const items = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await github(token, `${endpoint}?per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) return { items, partial: false };
  }
  return { items, partial: true };
}

function message(item, kind) {
  return { id: item.id, kind, author: item.user?.login, body: item.body,
    date: item.submitted_at ?? item.created_at, url: item.html_url };
}

export async function conversation(number, token) {
  const [comments, reviews, inline] = await Promise.all([
    collect(`${repository}/issues/${number}/comments`, 10, token),
    collect(`${repository}/pulls/${number}/reviews`, 10, token),
    collect(`${repository}/pulls/${number}/comments`, 10, token),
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

export async function pullFiles(number, token) {
  const pr = await pull(number, token);
  const { items, partial } = await collect(`${repository}/pulls/${number}/files`, 30, token);
  const current = await pull(number, token);
  if (current.head.sha !== pr.head.sha || current.base.sha !== pr.base.sha) {
    throw new InputError('PR 在加载时有更新，请刷新页面。', 409);
  }
  return { head: pr.head.sha, base: pr.base.sha, partial: partial || items.length < pr.changed_files,
    files: items.map(file => ({ name: file.filename, previousName: file.previous_filename,
      kind: catalogType(file.filename), status: file.status, additions: file.additions,
      deletions: file.deletions, patch: file.patch })) };
}

export async function pullTranslations(number, token, file) {
  const type = catalogType(file ?? '');
  if (!type) throw new InputError('请选择 Classic、NeoUI 或 Installer 的语言文件。', 400);
  const { head, base, files } = await pullFiles(number, token);
  const change = files.find(item => item.name === file);
  if (!change) throw new InputError('该文件不在这个 PR 的变更中。', 404);
  const compare = await github(token, `${repository}/compare/${base}...${head}?per_page=1`);
  const start = compare.merge_base_commit?.sha;
  if (!revision(start)) throw new Error('Missing PR merge base');
  const snapshots = new Map();
  const read = (name, sha) => {
    const path = encodeURI(name);
    const key = sha + '/' + path;
    if (!snapshots.has(key)) {
      snapshots.set(key, token
        ? github(token, `${repository}/contents/${path}?ref=${sha}`, { raw: true, missing: true })
        : readPublicSnapshot(key));
    }
    return snapshots.get(key);
  };
  const oldPath = change.previousName ?? file;
  if (catalogType(oldPath) !== type) throw new InputError('这个文件的格式有变更，请查看文件差异。', 422);
  const [before, after, ...references] = await Promise.all([
    change.status === 'added' ? null : read(oldPath, start),
    change.status === 'removed' ? null : read(file, head),
    ...(type === 'neo' || type === 'installer' ? [
      read(`${type}/zh-CN.json`, start), read(`${type}/zh-CN.json`, head),
      read(`${type}/en-US.json`, start), read(`${type}/en-US.json`, head),
    ] : []),
  ]);
  if ((change.status !== 'added' && before === null) || (change.status !== 'removed' && after === null)) {
    throw new InputError('无法取得该文件的 PR 快照，请查看文件差异。', 409);
  }
  try {
    return { head, base, changes: translationDiff(type, before, after, references) };
  } catch {
    throw new InputError('此文件无法解析为词条，请查看文件差异。', 422);
  }
}

async function readPublicSnapshot(path) {
  const response = await fetch(`https://raw.githubusercontent.com/${upstream}/${path}`, { redirect: 'manual' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub snapshot unavailable');
  return response.text();
}

export async function submitComment(session, number, payload) {
  const { body, thread } = payload ?? {};
  if (typeof body !== 'string' || !body.trim() || body.length > 10000
      || (thread !== undefined && (!Number.isSafeInteger(thread) || thread < 1))) {
    throw new InputError('请填写评论，最多 10000 个字符。', 422);
  }
  await pull(number, session.token);
  const endpoint = thread === undefined ? `${repository}/issues/${number}/comments`
    : `${repository}/pulls/${number}/comments/${thread}/replies`;
  const posted = await github(session.token, endpoint, { method: 'POST', body: { body: body.trim() } });
  return message(posted, thread === undefined ? 'comment' : 'inline');
}

function editableHead(pr) {
  const repo = pr.head.repo?.full_name;
  const branch = pr.head.ref;
  if (pr.state !== 'open' || !repo || !branch || pr.head.repo.private
      || branch === pr.head.repo.default_branch || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return { repo, branch };
}

export async function editPullTranslations(session, number, payload) {
  const { file, head, edits } = payload ?? {};
  const project = catalogType(typeof file === 'string' ? file : '');
  const locale = project && file.split('/')[1].replace(/\.(ts|json)$/, '');
  if (!project || !revision(head)) throw new InputError('请选择有效的语言文件。', 422);
  parseSubmission({ project, locale, edits, id: '0'.repeat(32) });
  const { token, user } = session;
  const pr = await pull(number, token);
  const destination = editableHead(pr);
  if (!destination) throw new InputError('此 PR 的分支无法在网页上编辑。', 409);
  if (pr.head.sha !== head) throw new InputError('PR 已有新提交，请刷新后再编辑。', 409);
  if (pr.user.id !== user.id) {
    const canWrite = (await github(token, repository)).permissions?.push;
    if (!canWrite || (destination.repo !== upstream && !pr.maintainer_can_modify)) {
      throw new InputError('只有 PR 作者，或获得作者授权的维护者，可以修改这个分支。', 403);
    }
  }
  const changed = await pullTranslations(number, token, file);
  if (changed.head !== head) throw new InputError('PR 已有新提交，请刷新后再编辑。', 409);
  const editable = new Set(changed.changes.filter(row => row.proposed).map(row => JSON.stringify(row.key)));
  if (edits.some(edit => !editable.has(JSON.stringify(edit.key)))) {
    throw new InputError('请编辑这个 PR 中已有的译文变更。', 422);
  }
  const root = '/repos/' + destination.repo;
  const raw = name => github(token, `${root}/contents/${encodeURI(name)}?ref=${head}`, { raw: true });
  const source = await raw(file);
  const result = project === 'classic' ? patchClassic(source, edits)
    : patchNeo(source, (await Promise.all([raw(`${project}/en-US.json`), raw(`${project}/zh-CN.json`)])).map(JSON.parse), edits);
  if (source === result) throw new InputError('译文没有变化。', 422);
  const original = await github(token, `${root}/git/commits/${head}`);
  try {
    const tree = await github(token, root + '/git/trees', { method: 'POST', body: {
      base_tree: original.tree.sha, tree: [{ path: file, mode: '100644', type: 'blob', content: result }],
    } });
    const commit = await github(token, root + '/git/commits', { method: 'POST', body: {
      message: `Revise ${locale} translations in PR #${number}`, tree: tree.sha, parents: [head],
    } });
    const ref = destination.branch.split('/').map(encodeURIComponent).join('/');
    await github(token, `${root}/git/refs/heads/${ref}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
    return { head: commit.sha };
  } catch (error) {
    if ([403, 404].includes(error.status)) throw new InputError('GitHub 未授权当前账户写入这个 PR 的分支。', 403);
    if ([409, 422].includes(error.status)) throw new InputError('GitHub 未接受更新。请刷新 PR 并检查分支规则。', 409);
    throw error;
  }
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
