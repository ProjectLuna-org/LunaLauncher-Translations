// SPDX-License-Identifier: MPL-2.0
import { showTranslations } from './translation-view.js?v=2';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const number = /^[1-9]\d{0,8}$/.test(query.get('pr') ?? '') ? Number(query.get('pr')) : 0;
const tab = query.get('tab') === 'diff' ? 'files' : query.get('tab') === 'discussion' ? 'discussion' : 'translations';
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
let editing;
let editedFile;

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
  const response = await fetch(path, { cache: 'no-store', ...options });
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
  if (message.kind === 'inline' && !message.reply) {
    const reply = el('details', null, 'inline-reply');
    const form = el('form');
    const field = el('textarea');
    field.required = true;
    field.maxLength = 10000;
    field.rows = 3;
    field.setAttribute('aria-label', '回复行内评论');
    const send = el('button', '发送回复');
    const error = el('p', null, 'error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    form.append(field, send, error);
    form.addEventListener('submit', event => {
      event.preventDefault();
      postComment(form, field, message.id);
    });
    reply.append(el('summary', '回复'), form);
    card.append(reply);
  }
  return card;
}

async function postComment(form, field, thread) {
  const button = form.querySelector('button');
  const error = form.querySelector('.error');
  const body = field.value.trim();
  if (!body || button.disabled) return;
  button.disabled = field.disabled = true;
  error.hidden = true;
  try {
    await api(endpoint + '/comment', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, thread }) });
    field.value = '';
    await loadDetail();
    notice('已发到 GitHub。');
  } catch (problem) {
    error.textContent = problem.message;
    error.hidden = false;
  } finally {
    button.disabled = field.disabled = false;
  }
}

function renderCommentAccess() {
  const enabled = Boolean(account && prInfo && tab === 'discussion');
  $('comment-box').hidden = !enabled;
  $('content').classList.toggle('can-comment', enabled);
}

function showFileSelector(content, pr, files, version) {
  const supported = files.filter(file => file.kind);
  if (!supported.length) {
    content.replaceChildren(el('p', '这个 PR 没有可按词条显示的语言文件。', 'empty'),
      link('查看文件差异', `?pr=${number}&tab=diff`));
    return;
  }
  const selector = el('select');
  selector.id = 'catalog-file';
  selector.append(...supported.map(file => {
    const option = el('option', file.name);
    option.value = file.name;
    return option;
  }));
  if (supported.some(file => file.name === editedFile)) selector.value = editedFile;
  const label = el('label', '语言文件 ');
  label.htmlFor = selector.id;
  label.append(selector);
  const toolbar = el('div', null, 'pull-toolbar');
  toolbar.append(label, link('查看文件差异', `?pr=${number}&tab=diff`));
  const rows = el('div');
  content.replaceChildren(toolbar, rows);
  let selection = 0;
  const show = async () => {
    const current = ++selection;
    const file = selector.value;
    revisions = null;
    renderReview();
    rows.replaceChildren(el('p', '正在加载词条…', 'empty'));
    try {
      const result = await api(endpoint + '/translations?' + new URLSearchParams({ file }));
      if (version !== sequence || current !== selection) return;
      if (result.head !== pr.head || result.base !== pr.base) throw new Error('PR 已更新，请刷新页面。');
      await accountReady;
      if (version !== sequence || current !== selection) return;
      const canEdit = pr.canEdit || (pr.editableByAuthor && account?.id === pr.authorID);
      showTranslations(rows, result.changes, el, canEdit ? row => openTranslationEdit(row, file, result.head) : null);
      revisions = { head: result.head, base: result.base };
    } catch (error) {
      if (version === sequence && current === selection) rows.replaceChildren(el('p', error.message, 'error'));
    } finally {
      if (version === sequence && current === selection) renderReview();
    }
  };
  selector.addEventListener('change', show);
  return show();
}

function openTranslationEdit(row, file, head) {
  editing = { row, file, head };
  $('edit-source').textContent = row.source ?? row.note;
  $('edit-error').hidden = true;
  $('edit-forms').replaceChildren(...row.proposed.values.map((value, index) => {
    const label = el('label', row.plural ? '复数形式 ' + (index + 1) : '新译文');
    const field = el('textarea');
    field.value = value;
    field.rows = 4;
    field.maxLength = 16000;
    label.append(field);
    return label;
  }));
  $('edit-translation').showModal();
}

function renderReview() {
  const visible = Boolean(canReview && prInfo?.state === 'open' && !prInfo.draft);
  $('review-box').hidden = !visible;
  if (!visible) return;
  const ownPull = account?.id === prInfo.authorID;
  $('review-body').hidden = $('review-body').labels[0].hidden = $('approve').hidden = $('reject').hidden = ownPull;
  $('merge').hidden = !ownPull;
  $('review-body').disabled = $('approve').disabled = $('reject').disabled = $('merge').disabled = !revisions || submitting;
  $('review-hint').replaceChildren(!revisions ? link('先查看译文变更', `?pr=${number}`)
    : ownPull ? '你可以按 GitHub 的分支规则合并这个 PR。' : '审核将关联你查看的提交版本。');
}

async function loadDetail() {
  const version = ++sequence;
  const content = $('content');
  revisions = null;
  $('refresh').disabled = true;
  renderReview();
  content.replaceChildren(el('p', '正在加载…', 'empty'));
  notice('');
  try {
    const [pr, result] = await Promise.all([
      api(endpoint), api(endpoint + (tab === 'discussion' ? '/conversation' : '/files')),
    ]);
    if (version !== sequence) return;
    prInfo = pr;
    $('title').textContent = pr.title + ' #' + pr.number;
    $('metadata').replaceChildren(badge(pr.draft && pr.state === 'open' ? 'draft' : pr.state),
      el('span', `@${pr.author ?? 'ghost'} · ${pr.headBranch} → ${pr.baseBranch}`, 'pull-meta'));
    $('files').textContent = `文件变更 (${pr.files})`;
    if (tab === 'translations') {
      await showFileSelector(content, pr, result.files, version);
      if (version !== sequence) return;
    } else if (tab === 'files') {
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
      if (result.head === pr.head && result.base === pr.base) revisions = { head: result.head, base: result.base };
    } else {
      content.replaceChildren(comment({ author: pr.author, date: pr.createdAt, body: pr.body || '没有说明。' }),
        ...result.messages.map(comment));
    }
    if (result.partial) content.append(link('在 GitHub 查看完整记录 ↗', pr.url));
    renderCommentAccess();
    renderReview();
  } catch (error) {
    if (version === sequence) content.replaceChildren(el('p', error.message, 'error'));
  } finally {
    if (version === sequence) $('refresh').disabled = false;
  }
}

async function loadAccountState() {
  try {
    const session = await api('/api/session');
    account = session.user;
    $('login').hidden = !session.enabled || Boolean(account);
    $('identity').hidden = !account;
    renderCommentAccess();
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
  $('login').href += '?pr=' + number + (tab === 'discussion' ? '&tab=discussion' : tab === 'files' ? '&tab=diff' : '');
  $('github').href = githubRoot + '/pull/' + number;
  $('translations').href = '?pr=' + number;
  $('discussion').href = '?pr=' + number + '&tab=discussion';
  $('files').href = '?pr=' + number + '&tab=diff';
  $(tab).setAttribute('aria-current', 'page');
  $('refresh').addEventListener('click', loadDetail);
  $('edit-translation').addEventListener('cancel', event => { if ($('edit-save').disabled) event.preventDefault(); });
  $('edit-save').addEventListener('click', async () => {
    const { row, file, head } = editing;
    const after = [...$('edit-forms').querySelectorAll('textarea')].map(field => field.value);
    const error = $('edit-error');
    error.hidden = true;
    $('edit-save').disabled = $('edit-cancel').disabled = true;
    try {
      await api(endpoint + '/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file, head, edits: [{ key: row.key, before: row.proposed, after }] }) });
      editedFile = file;
      $('edit-translation').close();
      await loadDetail();
      notice('新译文已提交到 PR。');
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    } finally { $('edit-save').disabled = $('edit-cancel').disabled = false; }
  });
  $('comment-form').addEventListener('submit', event => {
    event.preventDefault();
    postComment(event.currentTarget, $('comment-body'));
  });
  for (const [id, event, title] of [['approve', 'APPROVE', '批准 PR'],
    ['reject', 'REQUEST_CHANGES', '请求修改'], ['merge', 'MERGE', '合并 PR']]) {
    $(id).addEventListener('click', () => {
      if (event === 'REQUEST_CHANGES' && !$('review-body').value.trim()) {
        notice('请填写请求修改的原因。');
        $('review-body').focus();
        return;
      }
      reviewEvent = event;
      $('confirm-title').textContent = `${title} #${number}`;
      $('confirm-description').textContent = event === 'MERGE'
        ? `将通过 GitHub 把这个 PR 合并到 ${prInfo.baseBranch}。` : '审核会以当前 GitHub 账户的身份发布到这个 PR。';
      $('confirm-action').textContent = event === 'MERGE' ? '确认合并' : '发布审核';
      $('confirm-review').returnValue = 'cancel';
      $('confirm-review').showModal();
    });
  }
  $('confirm-review').addEventListener('close', async () => {
    if ($('confirm-review').returnValue !== 'confirm' || !revisions) return;
    submitting = true;
    renderReview();
    try {
      const merging = reviewEvent === 'MERGE';
      const payload = merging ? revisions : { ...revisions, event: reviewEvent, body: $('review-body').value };
      await api(endpoint + (merging ? '/merge' : '/review'), { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (merging) {
        await loadDetail();
        if (prInfo.state === 'open') {
          prInfo.state = 'merged';
          $('metadata').firstChild.replaceWith(badge('merged'));
        }
        notice('PR 已合并。');
      } else {
        $('review-body').value = '';
        notice('已发布审核。可在「讨论」中查看。');
      }
    } catch (error) { notice(error.message); }
    finally { submitting = false; renderReview(); }
  });
  loadDetail();
} else {
  $('login').href += '?view=pulls';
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
const accountReady = loadAccountState();
