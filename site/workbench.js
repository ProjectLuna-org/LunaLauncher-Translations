// SPDX-License-Identifier: MPL-2.0
import { registerAgentTools } from './agent-tools.js?v=2';
import { draftCloud, markActivity } from './draft-cloud.js?v=2';

const $ = id => document.getElementById(id);
const request = async (url, options) => {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '请求失败，请稍后重试。');
  return data;
};
const post = (url, body) => request(url, { method: 'POST',
  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const make = (tag, className, content) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
};
const statusNames = { missing: '未翻译', unfinished: '待核对', done: '已翻译', draft: '草稿', pending: '待合入' };
const projectNames = { classic: 'Classic UI', neo: 'NeoUI' };
const indexes = { classic: '/index_v2.json', neo: '/neo/index.json' };
const defaults = { classic: 'zh', neo: 'zh-CN' };
const pageSize = 45;
const displayNames = new Intl.DisplayNames(['zh-CN'], { type: 'language', fallback: 'none' });
const cache = new Map();
const state = {
  project: 'classic', locale: '', group: '', rows: [], selected: null, page: 0,
  load: 0, pluralForms: null, session: { enabled: false, user: null }, sending: false,
};

function catalog(url) {
  if (!cache.has(url)) cache.set(url, request(url).catch(error => {
    cache.delete(url);
    throw error;
  }));
  return cache.get(url);
}

function languageName(code) {
  if (code === 'zh') return '简体中文 (zh)';
  const [language, variant] = code.split('@');
  let name;
  try { name = displayNames.of(language.replaceAll('_', '-')); } catch {}
  return [name, variant].filter(Boolean).length ? `${name ?? language} (${code})` : code;
}

function notify(message, link) {
  const node = $('notice');
  node.replaceChildren(message);
  if (link) {
    const anchor = make('a', null, `查看 PR #${link.number}`);
    anchor.href = '/pulls/?pr=' + link.number;
    node.append(' ', anchor);
  }
  node.hidden = !message;
}

function draftBucket() {
  return cloud.bucket(`${state.project}/${state.locale}`) ?? { edits: {} };
}

const cloud = draftCloud(request, post, error => {
  if (error) notify(error);
  else {
    renderCoverage();
    renderEntries();
    renderEditor();
    renderMyPulls();
  }
});

function writeBucket(bucket, sync = true) {
  cloud.write(state.project, state.locale, bucket, sync);
  renderCoverage();
  if (sync) refreshActivity();
}

function status(row, bucket) {
  if (Object.hasOwn(bucket.edits, row.id)) return 'draft';
  if (row.pendingPR) return 'pending';
  if (row.publicDraft) return 'draft';
  return publishedStatus(row);
}

function publishedStatus(row) {
  if (!row.values.some(value => value?.trim())) return 'missing';
  return row.unfinished ? 'unfinished' : 'done';
}

function renderCoverage() {
  let done = 0;
  let missing = 0;
  for (const row of state.rows) {
    const current = publishedStatus(row);
    if (current === 'done') done++;
    if (current === 'missing') missing++;
  }
  $('progress').max = state.rows.length || 1;
  $('progress').value = done;
  $('progress-label').textContent = state.rows.length ? `已翻译 ${done.toLocaleString()} / ${state.rows.length.toLocaleString()}` : '';
  $('missing-label').hidden = missing === 0;
  $('missing-label').textContent = `未翻译 ${missing.toLocaleString()}`;
  const count = Object.keys(draftBucket().edits).length;
  $('review').disabled = !count || state.sending;
  $('review').textContent = count ? `提交 PR (${count})` : '提交 PR';
  const bucket = draftBucket();
  const drafts = state.rows.filter(row => row.publicDraft || Object.hasOwn(bucket.edits, row.id)).length;
  $('draft-count').hidden = !drafts;
  $('draft-count').textContent = `有草稿 (${drafts})`;
}

function renderMyPulls() {
  const node = $('my-pulls');
  const submissions = cloud.getSubmissions().slice(0, 5);
  node.hidden = !submissions.length;
  node.replaceChildren('我的投稿', ...submissions.map(pr => {
    const anchor = make('a', null, `#${pr.pr} · ${projectNames[pr.project]} · ${pr.locale} · ${{ open: '待合入', merged: '已合入', closed: '已关闭' }[pr.state]}`);
    anchor.href = '/pulls/?pr=' + pr.pr;
    return anchor;
  }));
}

let activityVersion = 0;
async function refreshActivity() {
  if (!state.locale) return;
  const version = ++activityVersion;
  const { project, locale, rows } = state;
  try {
    const activity = await request('/api/translation-activity?' + new URLSearchParams({ project, locale }), { cache: 'no-store' });
    if (version !== activityVersion || rows !== state.rows) return;
    const copy = rows.map(row => ({ ...row }));
    await markActivity(copy, activity);
    if (version !== activityVersion || rows !== state.rows) return;
    let selectedUpdated = false;
    for (const [index, row] of copy.entries()) {
      if (rows[index] === state.selected) {
        selectedUpdated = JSON.stringify(rows[index].values) !== JSON.stringify(row.values)
          || rows[index].unfinished !== row.unfinished || rows[index].pendingPR !== row.pendingPR || rows[index].publicDraft !== row.publicDraft;
      }
      Object.assign(rows[index], row);
    }
    renderGroups();
    renderEntries();
    renderCoverage();
    if (state.session.user && activity.recent) {
      cloud.setSubmissions(activity.recent);
      renderMyPulls();
    }
    if (selectedUpdated && !$('editor').contains(document.activeElement)) renderEditor();
  } catch {}
}

function renderGroups() {
  const counts = new Map();
  const overall = { done: 0, total: state.rows.length };
  for (const row of state.rows) {
    if (!counts.has(row.group)) counts.set(row.group, { done: 0, total: 0 });
    const component = counts.get(row.group);
    component.total++;
    if (publishedStatus(row) === 'done') {
      component.done++;
      overall.done++;
    }
  }
  const ordered = [['', overall], ...[...counts].sort(([a], [b]) => a.localeCompare(b))];
  $('groups').replaceChildren(...ordered.map(([group, { done, total }]) => {
    const name = group || '全部组件';
    const button = make('button', 'group');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(state.group === group));
    button.title = `${name} · 已翻译 ${done} / ${total}`;
    const count = make('span', null, `${done.toLocaleString()} / ${total.toLocaleString()}`);
    count.setAttribute('aria-label', `已翻译 ${done} 条，共 ${total} 条`);
    button.append(make('span', null, name), count);
    button.addEventListener('click', () => {
      state.group = group;
      state.page = 0;
      state.selected = null;
      renderGroups();
      renderEntries();
      renderEditor();
    });
    return button;
  }));
}

function renderEntries() {
  const bucket = draftBucket();
  const query = $('search').value.toLocaleLowerCase().trim();
  const filter = $('filter').value;
  const rows = state.rows.filter(row => (!state.group || row.group === state.group)
    && (filter === 'all' || status(row, bucket) === filter)
    && (!query || [row.source, row.label, ...row.values, ...(bucket.edits[row.id]?.after ?? [])]
      .some(value => value?.toLocaleLowerCase().includes(query))));
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  state.page = Math.min(state.page, pages - 1);
  const start = state.page * pageSize;
  $('page-prev').disabled = state.page === 0;
  $('page-next').disabled = state.page >= pages - 1;
  $('page-label').textContent = rows.length ? `${start + 1}–${Math.min(start + pageSize, rows.length)} / ${rows.length}` : '0 条词条';
  $('entries').replaceChildren(...rows.slice(start, start + pageSize).map(row => {
    const button = make('button', 'entry');
    const entryStatus = status(row, bucket);
    const content = make('span');
    content.append(make('span', 'entry-source', row.source || '（空原文）'), make('span', 'entry-context', row.label));
    button.type = 'button';
    button.setAttribute('aria-pressed', String(state.selected === row));
    button.append(content, make('span', 'status ' + entryStatus, statusNames[entryStatus]));
    button.addEventListener('click', () => {
      $('entries').querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      state.selected = row;
      renderEditor();
      if (matchMedia('(max-width: 680px)').matches) $('editor').scrollIntoView({ block: 'nearest' });
    });
    return button;
  }));
  if (!rows.length && state.locale) $('entries').append(make('p', 'empty', '没有符合条件的词条。'));
}

function renderEditor() {
  const pane = $('editor');
  const row = state.selected;
  if (!row) {
    pane.replaceChildren(make('p', 'empty', '选择一条词条开始翻译。'));
    return;
  }
  const bucket = draftBucket();
  const draft = bucket.edits[row.id];
  const rowStatus = status(row, bucket);
  const heading = make('div', 'editor-heading');
  heading.append(make('h2', null, row.group), make('span', 'status ' + rowStatus, statusNames[rowStatus]));
  pane.replaceChildren(heading, make('p', 'source-label', '原文'), make('pre', 'source-text', row.source));
  if (row.note) pane.append(make('p', 'key-note', row.note));
  if (row.pendingPR) {
    const link = make('a', 'key-note', `在 PR #${row.pendingPR} 中等待合入`);
    link.href = '/pulls/?pr=' + row.pendingPR;
    pane.append(link);
  } else if (row.publicDraft && !draft) {
    pane.append(make('p', 'key-note', '有贡献者正在翻译这个词条。'));
  }
  const unsupported = row.plural && !state.pluralForms;
  const forms = row.plural ? (state.pluralForms || row.values.length || 1) : 1;
  const fields = [];
  for (let index = 0; index < forms; index++) {
    const field = make('textarea');
    field.id = `translation-${index}`;
    field.value = (draft?.after ?? row.values)[index] ?? '';
    field.maxLength = 16000;
    field.rows = row.plural ? 3 : 6;
    field.readOnly = unsupported;
    const label = make('label', null, '译文 · ' + (row.plural ? `复数形式 ${index + 1}` : languageName(state.locale)));
    label.htmlFor = field.id;
    pane.append(label, field);
    fields.push(field);
  }
  if (unsupported) {
    pane.append(make('p', 'empty', '此语言的 Qt 复数形式需要在 Qt Linguist 中编辑。'));
    return;
  }
  const error = make('p', 'error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const actions = make('div', 'editor-footer');
  const reset = make('button', null, '撤销草稿');
  const copy = make('button', null, '复制原文');
  const save = make('button', 'primary', '保存草稿');
  reset.hidden = !draft;
  reset.addEventListener('click', () => {
    const next = draftBucket();
    delete next.edits[row.id];
    next.id = null;
    writeBucket(next);
    renderEntries();
    renderEditor();
  });
  copy.addEventListener('click', () => {
    fields[0].value = row.source;
    fields[0].focus();
  });
  save.addEventListener('click', () => {
    const values = fields.map(field => field.value);
    try { saveDrafts({ project: state.project, locale: state.locale, entries: [{ id: row.id, values }] }); }
    catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    }
  });
  actions.append(copy, reset, save);
  pane.append(error, actions);
}

async function load(project, locale) {
  const sequence = ++state.load;
  Object.assign(state, { project, locale: '', selected: null, group: '', page: 0, rows: [] });
  $('locale').disabled = true;
  $('groups').replaceChildren();
  $('entries').replaceChildren(make('p', 'empty', '正在加载词条…'));
  renderEditor();
  renderCoverage();
  try {
    const index = await catalog(indexes[project]);
    if (sequence !== state.load) return;
    const languages = Object.keys(index.languages);
    locale = languages.includes(locale) ? locale : defaults[project];
    if (!languages.includes(locale)) locale = languages[0];
    $('locale').replaceChildren(...languages.map(code => {
      const option = make('option', null, languageName(code));
      option.value = code;
      return option;
    }));
    $('locale').value = locale;
    $('locale').disabled = false;
    const [keys, translations] = await Promise.all([
      catalog(`/catalogs/${project}.json`), catalog(`/catalogs/${project}/${encodeURIComponent(locale)}.json`),
    ]);
    if (sequence !== state.load) return;
    const rows = keys.map((entry, index) => {
      const [values, unfinished] = translations.rows[index];
      if (project === 'classic') {
        const [group, source, note, plural] = entry;
        return { key: entry, id: JSON.stringify(entry), group, source, note, plural, values, unfinished, label: group };
      }
      const [key, source] = entry;
      const label = key.join('.');
      return { key, id: JSON.stringify(key), group: key[0], source, note: label, values: [values], unfinished: false, label };
    });
    Object.assign(state, { locale, rows, pluralForms: translations.pluralForms });
    const selection = new URLSearchParams({ project, locale });
    history.replaceState(null, '', '?' + selection);
    $('login').href = '/api/auth/login?' + selection;
    renderGroups();
    renderEntries();
    renderCoverage();
    refreshActivity();
  } catch {
    if (sequence !== state.load) return;
    $('entries').replaceChildren(make('p', 'empty', '词条加载失败，请刷新页面重试。'));
  }
}

async function loadSession() {
  try { state.session = await request('/api/session'); } catch {}
  const { enabled, user } = state.session;
  $('login').hidden = !enabled || Boolean(user);
  $('logout').hidden = !user;
  $('identity').hidden = !user;
  $('identity').textContent = user ? '@' + user.login : '';
  try { await cloud.useAccount(user); } catch {}
}

function saveDrafts({ project, locale, entries }) {
  if (state.sending) throw new Error('请等待当前投稿完成。');
  if (!state.locale || project !== state.project || locale !== state.locale) {
    throw new Error('请先打开要编辑的语言。');
  }
  if (!Array.isArray(entries) || !entries.length || entries.length > 100) throw new Error('每次可编辑 1 到 100 条译文。');
  const edits = { ...draftBucket().edits };
  const rows = new Map(state.rows.map(row => [row.id, row]));
  const pattern = project === 'classic' ? /%L?(?:[1-9]\d*|n)/g : /\{(?:[A-Za-z_][\w-]*|\d+)\}/g;
  const args = value => (value.match(pattern) ?? []).sort().join('\n');
  const seen = new Set();
  for (const { id, values } of entries) {
    const row = rows.get(id);
    if (!row || seen.has(id)) throw new Error('词条标识无效或重复，请先读取词条列表。');
    seen.add(id);
    const forms = row.plural ? state.pluralForms : 1;
    if (!Array.isArray(values) || values.length !== forms
      || values.some(value => typeof value !== 'string' || !value.trim() || value.length > 16000)) {
      throw new Error(`请填写词条「${row.source.slice(0, 60)}」的所有译文。`);
    }
    if (values.some(value => args(value) !== args(row.source))) {
      throw new Error(`请保留词条「${row.source.slice(0, 60)}」的占位符。`);
    }
    if (!row.unfinished && JSON.stringify(values) === JSON.stringify(row.values)) throw new Error('译文没有变化。');
    edits[id] = { key: row.key, before: { values: row.values, unfinished: row.unfinished }, after: values };
  }
  const count = Object.keys(edits).length;
  if (count > 100) throw new Error('同一语言最多保留 100 条待提交的译文。');
  writeBucket({ edits });
  renderEntries();
  renderEditor();
  return { saved: entries.length, draftCount: count };
}

async function listLocales({ project } = {}) {
  if (project && !Object.hasOwn(indexes, project)) throw new Error('未知项目。');
  return Object.fromEntries(await Promise.all((project ? [project] : Object.keys(indexes)).map(async name => {
    const index = await catalog(indexes[name]);
    return [name, Object.keys(index.languages).map(code => ({ code, name: languageName(code) }))];
  })));
}

async function searchStrings({ project, locale, query = '', component = '', filter = 'missing', offset = 0, limit = 20 }) {
  if (!Object.hasOwn(indexes, project) || typeof locale !== 'string') throw new Error('请选择项目和语言。');
  if ((project !== state.project || locale !== state.locale) && state.sending) throw new Error('请等待当前投稿完成。');
  if (project !== state.project || locale !== state.locale) {
    const index = await catalog(indexes[project]);
    if (!Object.hasOwn(index.languages, locale)) throw new Error('该语言暂不可用。');
    $('project').value = project;
    await load(project, locale);
  }
  if (project !== state.project || locale !== state.locale) throw new Error('语言文件加载失败或选择已变更。');
  if (filter !== 'all' && !Object.hasOwn(statusNames, filter)) throw new Error('未知词条状态。');
  const bucket = draftBucket();
  const needle = String(query).trim().toLocaleLowerCase();
  const rows = state.rows.filter(row => (!component || row.group === component)
    && (filter === 'all' || status(row, bucket) === filter)
    && (!needle || [row.source, row.label, ...row.values, ...(bucket.edits[row.id]?.after ?? [])]
      .some(value => value?.toLocaleLowerCase().includes(needle))));
  const start = Number.isInteger(offset) ? Math.max(0, offset) : 0;
  const size = Number.isInteger(limit) ? Math.min(40, Math.max(1, limit)) : 20;
  return {
    project, locale, total: rows.length, nextOffset: start + size < rows.length ? start + size : null,
    entries: rows.slice(start, start + size).map(row => ({
      id: row.id, component: row.group, source: row.source, note: row.note, status: status(row, bucket),
      values: bucket.edits[row.id]?.after ?? row.values, forms: row.plural ? state.pluralForms : 1,
    })),
  };
}

const agentAPI = Object.freeze({ listLocales, searchStrings, saveDrafts });
Object.defineProperty(window, 'lunaTranslations', { value: agentAPI });
registerAgentTools(document.modelContext ?? navigator.modelContext, agentAPI);

const params = new URLSearchParams(location.search);
const initialProject = params.get('project') === 'neo' ? 'neo' : 'classic';
const authErrors = {
  unavailable: 'GitHub 登录暂未配置。', expired: '登录请求已过期，请重新登录。',
  denied: 'GitHub 授权未完成，提交译文需要公开仓库权限。', failed: 'GitHub 登录失败，请稍后重试。',
  exchange: '登录站点未能从 GitHub 换取令牌，请重新登录。',
  identity: '登录站点未能读取 GitHub 账户，请重新登录。',
  session: '登录站点未能创建会话，请重新登录。',
};
if (Object.hasOwn(authErrors, params.get('auth'))) notify(authErrors[params.get('auth')]);
$('project').value = initialProject;
load(initialProject, params.get('locale'));
loadSession();
window.addEventListener('focus', refreshActivity);
setInterval(() => { if (!document.hidden) refreshActivity(); }, 45000);
$('draft-count').addEventListener('click', () => {
  $('filter').value = 'draft';
  state.group = '';
  $('search').value = '';
  state.page = 0;
  renderGroups();
  renderEntries();
});
$('project').addEventListener('change', () => load($('project').value));
$('locale').addEventListener('change', () => load(state.project, $('locale').value));
for (const [id, event] of [['search', 'input'], ['filter', 'change']]) {
  $(id).addEventListener(event, () => { state.page = 0; renderEntries(); });
}
for (const [id, offset] of [['page-prev', -1], ['page-next', 1]]) {
  $(id).addEventListener('click', () => {
    state.page += offset;
    renderEntries();
    $('entries').scrollTop = 0;
  });
}
$('logout').addEventListener('click', async () => {
  try { await post('/api/auth/logout', {}); await loadSession(); }
  catch (error) { notify(error.message); }
});
$('review').addEventListener('click', () => {
  if (!state.session.enabled) {
    notify('站点尚未开放 GitHub 登录。你仍可浏览词条和保存本地草稿。');
    return;
  }
  if (!state.session.user) {
    location.assign($('login').href);
    return;
  }
  const count = Object.keys(draftBucket().edits).length;
  $('submission-summary').textContent = `${projectNames[state.project]} · ${languageName(state.locale)} · ${count} 条译文。将使用 @${state.session.user.login} 的 fork 创建 PR。`;
  $('submission-error').hidden = true;
  $('submission').showModal();
});
$('submission').addEventListener('cancel', event => { if (state.sending) event.preventDefault(); });
$('submit').addEventListener('click', async () => {
  const bucket = draftBucket();
  bucket.id ??= crypto.randomUUID().replaceAll('-', '');
  state.sending = true;
  $('submit').disabled = $('cancel').disabled = true;
  $('submit').textContent = '正在创建…';
  $('submission-error').hidden = true;
  writeBucket(bucket, false);
  try {
    const draftRevision = await cloud.beforeSubmit(state.project, state.locale);
    const response = await post('/api/submit', {
      project: state.project, locale: state.locale, id: bucket.id, edits: Object.values(bucket.edits), draftRevision,
    });
    if (response.recorded === false) {
      notify('GitHub PR 已创建，云端记录保存失败。草稿保留，可重新提交以补写记录。', response);
      $('submission').close();
      return;
    }
    writeBucket({ edits: {} }, false);
    cloud.afterSubmit(state.project, state.locale).catch(error => notify(error.message));
    refreshActivity();
    $('submission').close();
    renderEntries();
    renderEditor();
    notify('已创建翻译 PR。', response);
  } catch (error) {
    $('submission-error').textContent = error.message;
    $('submission-error').hidden = false;
    await loadSession();
  } finally {
    state.sending = false;
    $('submit').disabled = $('cancel').disabled = false;
    $('submit').textContent = '创建 GitHub PR';
    renderCoverage();
  }
});
