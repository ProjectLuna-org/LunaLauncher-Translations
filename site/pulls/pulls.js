// SPDX-License-Identifier: MPL-2.0
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const number = /^[1-9]\d{0,8}$/.test(query.get('pr') ?? '') ? Number(query.get('pr')) : 0;
const tab = query.get('tab') === 'files' ? 'files' : 'discussion';
const githubRoot = 'https://github.com/ProjectLuna-org/LunaLauncher-Translations';
const endpoint = `/api/pulls/${number}`;
const stateNames = { open: '开放中', closed: '已关闭', merged: '已合并', draft: '草稿',
  APPROVED: '已批准', CHANGES_REQUESTED: '请求修改', DISMISSED: '已撤销审核', COMMENTED: '审核评论' };
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
let page = 1;
let sequence = 0;
let prInfo;
let revisions;
let canReview = false;
let account;
let reviewEvent;
let submitting = false;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function link(text, href) {
  const node = el('a', text);
  node.href = href;
  return node;
}

function badge(state) {
  return el('span', stateNames[state] ?? '审核', 'pull-label ' + state.toLowerCase());
}

function notice(text) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}

async function api(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '无法读取 PR。');
  return result;
}

function metadata(pr) {
  return `#${pr.number} · @${pr.author ?? 'ghost'} · ${date.format(new Date(pr.createdAt))}`;
}

async function loadList() {
  const version = ++sequence;
  const list = $('pull-list');
  $('previous').disabled = $('next').disabled = true;
  list.replaceChildren(el('li', '正在加载…'));
  notice('');
  try {
    const { pulls, hasNext } = await api(`/api/pulls?state=${$('state').value}&page=${page}`);
    if (version !== sequence) return;
    list.replaceChildren(...pulls.map(pr => {
      const row = el('li');
      row.append(badge(pr.draft && pr.state === 'open' ? 'draft' : pr.state),
        link(pr.title, `?pr=${pr.number}`), el('p', metadata(pr), 'pull-meta'));
      return row;
    }));
    if (!pulls.length) list.append(el('li', '没有符合条件的 PR。'));
    $('previous').disabled = page === 1;
    $('next').disabled = !hasNext;
  } catch (error) {
    if (version !== sequence) return;
    list.replaceChildren(el('li', error.message));
    $('previous').disabled = page === 1;
  }
}

function diff(patch) {
  const panel = el('pre', null, 'diff');
  for (const line of patch.split('\n')) {
    panel.append(el('span', line, line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove'
      : line.startsWith('@@') ? 'range' : ''));
  }
  return panel;
}

function githubLink(message) {
  const target = `${githubRoot}/pull/${number}`;
  return typeof message.url === 'string' && (message.url === target || message.url.startsWith(target + '#')
    || message.url.startsWith(target + '/files#')) ? message.url : target;
}

function comment(message) {
  const card = el('article', null, 'pull-comment');
  const header = el('header');
  header.append(el('strong', '@' + (message.author ?? 'ghost')));
  if (message.kind === 'review') header.append(badge(message.state));
  if (message.date) header.append(el('time', date.format(new Date(message.date))));
  if (message.url) header.append(link('GitHub ↗', githubLink(message)));
  card.append(header);
  if (message.kind === 'inline') {
    card.append(el('p', message.path + (message.line ? ` · 第 ${message.line} 行` : ''), 'pull-comment-body'));
    if (message.hunk && !message.reply) card.append(diff(message.hunk));
  }
  if (message.body) card.append(el('p', message.body, 'pull-comment-body'));
  if (message.replies?.length) {
    const replies = el('div', null, 'pull-replies');
    replies.append(...message.replies.map(comment));
    card.append(replies);
  }
  return card;
}

function renderReview() {
  const visible = Boolean(canReview && prInfo?.state === 'open' && !prInfo.draft);
  $('review-box').hidden = !visible;
  if (!visible) return;
  const ownPull = account?.login && account.login === prInfo.author;
  $('review-body').disabled = $('approve').disabled = $('reject').disabled = Boolean(ownPull || !revisions || submitting);
  $('review-hint').replaceChildren(ownPull ? '你是这个 PR 的作者，审核需由其他维护者提交。'
    : revisions ? '审核将关联你查看的提交版本。'
      : link('先查看文件变更', `?pr=${number}&tab=files`));
}

async function loadDetail() {
  const version = ++sequence;
  const content = $('content');
  revisions = null;
  renderReview();
  content.replaceChildren(el('p', '正在加载…', 'empty'));
  notice('');
  try {
    const [pr, result] = await Promise.all([
      api(endpoint), api(endpoint + (tab === 'files' ? '/files' : '/conversation')),
    ]);
    if (version !== sequence) return;
    prInfo = pr;
    $('title').textContent = pr.title + ' #' + pr.number;
    $('metadata').replaceChildren(badge(pr.draft && pr.state === 'open' ? 'draft' : pr.state),
      el('span', `@${pr.author ?? 'ghost'} · ${pr.headBranch} → ${pr.baseBranch}`, 'pull-meta'));
    $('files').textContent = `文件变更 (${pr.files})`;
    if (tab === 'files') {
      content.replaceChildren(...result.files.map(file => {
        const card = el('details', null, 'pull-file');
        const summary = el('summary');
        summary.append(el('strong', file.name), el('span', `+${file.additions}`, 'plus'), ' ', el('span', `−${file.deletions}`, 'minus'));
        card.append(summary);
        card.open = result.files.length === 1;
        const showPatch = () => card.append(file.patch ? diff(file.patch) : el('p', '请在 GitHub 查看此文件的完整差异。', 'empty'));
        if (card.open) showPatch();
        else card.addEventListener('toggle', showPatch, { once: true });
        return card;
      }));
      if (result.head === pr.head) revisions = { head: result.head, base: result.base };
    } else {
      content.replaceChildren(comment({ author: pr.author, date: pr.createdAt, body: pr.body || '没有说明。' }),
        ...result.messages.map(comment));
    }
    if (result.partial) content.append(link('在 GitHub 查看完整记录 ↗', pr.url));
    renderReview();
  } catch (error) {
    if (version === sequence) content.replaceChildren(el('p', error.message, 'error'));
  }
}

async function loadAccountState() {
  try {
    const session = await api('/api/session');
    account = session.user;
    $('login').hidden = !session.enabled || Boolean(account);
    $('identity').hidden = !account;
    if (!account) return;
    $('identity').textContent = '@' + account.login;
    if (!number) return;
    ({ canReview } = await api('/api/pulls/access'));
    renderReview();
  } catch (error) {
    if (number) notice(error.message);
  }
}

if (number) {
  $('detail').hidden = $('back').hidden = false;
  $('login').href += '?pr=' + number;
  $('github').href = githubRoot + '/pull/' + number;
  $('discussion').href = '?pr=' + number;
  $('files').href = '?pr=' + number + '&tab=files';
  $(tab).setAttribute('aria-current', 'page');
  $('refresh').addEventListener('click', loadDetail);
  for (const [id, event, title] of [['approve', 'APPROVE', '批准 PR'], ['reject', 'REQUEST_CHANGES', '请求修改']]) {
    $(id).addEventListener('click', () => {
      if (event === 'REQUEST_CHANGES' && !$('review-body').value.trim()) {
        notice('请填写请求修改的原因。');
        $('review-body').focus();
        return;
      }
      reviewEvent = event;
      $('confirm-title').textContent = `${title} #${number}`;
      $('confirm-review').returnValue = 'cancel';
      $('confirm-review').showModal();
    });
  }
  $('confirm-review').addEventListener('close', async () => {
    if ($('confirm-review').returnValue !== 'confirm' || !revisions) return;
    submitting = true;
    renderReview();
    try {
      await api(endpoint + '/review', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...revisions, event: reviewEvent, body: $('review-body').value }) });
      $('review-body').value = '';
      notice('已发布审核。可在「讨论」中查看。');
    } catch (error) { notice(error.message); }
    finally { submitting = false; renderReview(); }
  });
  loadDetail();
} else {
  $('list').hidden = false;
  $('state').addEventListener('change', () => { page = 1; loadList(); });
  $('previous').addEventListener('click', () => { page--; loadList(); });
  $('next').addEventListener('click', () => { page++; loadList(); });
  $('find').addEventListener('submit', event => {
    event.preventDefault();
    location.assign('?pr=' + $('number').valueAsNumber);
  });
  loadList();
}
if (query.has('auth')) notice('GitHub 登录未完成，请重新登录。');
loadAccountState();
