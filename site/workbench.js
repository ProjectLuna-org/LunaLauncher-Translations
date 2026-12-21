// SPDX-License-Identifier: MPL-2.0
import { registerAgentTools } from './agent-tools.js?v=3';
import { draftCloud, markActivity } from './draft-cloud.js?v=5';
import { applyI18n, getUiLang, mountLanguageSwitcher, t } from './ui-i18n.js?v=2';

const $ = id => document.getElementById(id);
const request = async (url, options) => {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? t('error.requestFailed'));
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
const statusKeys = ['missing', 'unfinished', 'done', 'draft', 'pending'];
const statusName = key => t('status.' + key);
const projectNames = { classic: 'Classic UI', neo: 'NeoUI', installer: 'Installer' };
const indexes = { classic: '/index_v2.json', neo: '/neo/index.json', installer: '/installer/index.json' };
const pageSize = 45;
let displayNames = new Intl.DisplayNames([getUiLang()], { type: 'language', fallback: 'none' });
const cache = new Map();
const pendingCatalogs = new Map();
const state = {
  project: 'classic', locale: '', group: '', rows: [], selected: null, page: 0,
  load: 0, pluralForms: null, session: { enabled: false, user: null }, sending: false,
  languages: [],
};

function defaultLocaleFor(project) {
  const lang = getUiLang();
  if (lang === 'ja-JP') return project === 'classic' ? 'ja' : 'ja-JP';
  if (lang === 'ru-RU') return project === 'classic' ? 'ru' : 'ru-RU';
  if (lang === 'en-US') return project === 'classic' ? 'en_GB' : 'en-US';
  return project === 'classic' ? 'zh' : 'zh-CN';
}

function catalog(url) {
  if (!cache.has(url)) cache.set(url, request(url).catch(error => {
    cache.delete(url);
    throw error;
  }));
  return cache.get(url);
}

function languageName(code) {
  if (code === 'zh' && getUiLang() === 'zh-CN') return '简体中文 (zh)';
  const [language, variant] = code.split('@');
  let name;
  try { name = displayNames.of(language.replaceAll('_', '-')); } catch {}
  return [name, variant].filter(Boolean).length ? `${name ?? language} (${code})` : code;
}

function renderLocaleOptions() {
  if (!state.languages.length) return;
  $('locale').replaceChildren(...state.languages.map(code => {
    const option = make('option', null, languageName(code));
    option.value = code;
    return option;
  }));
  if (state.locale) $('locale').value = state.locale;
}

function notify(message, link) {
  const node = $('notice');
  node.replaceChildren(message);
  if (link) {
    const anchor = make('a', null, t('pending.viewPR', { number: link.number }));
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
    if (state.locale) renderGroups();
    renderEntries();
    renderEditor();
    renderMyPulls();
  }
});

function writeBucket(bucket, sync = true) {
  cloud.write(state.project, state.locale, bucket, sync);
  renderCoverage();
  renderGroups();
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

const emptyCounts = () => ({ done: 0, draft: 0, pending: 0, unfinished: 0, missing: 0 });

function progressSegments(counts) {
  return Object.entries(counts).filter(([, count]) => count > 0).map(([status, count]) => {
    const segment = make('span');
    segment.dataset.status = status;
    segment.style.flexGrow = count;
    return segment;
  });
}

function renderCoverage() {
  const bucket = draftBucket();
  const counts = emptyCounts();
  for (const row of state.rows) counts[status(row, bucket)]++;
  $('coverage-bar').replaceChildren(...progressSegments(counts));
  const label = (id, count, value) => {
    $(id).hidden = count === 0;
    $(id).textContent = value;
  };
  const format = number => number.toLocaleString(getUiLang());
  label('progress-label', state.rows.length, t('coverage.done', { done: format(counts.done), total: format(state.rows.length) }));
  label('draft-count', counts.draft, t('coverage.draft', { count: format(counts.draft) }));
  label('pending-label', counts.pending, t('coverage.pending', { count: format(counts.pending) }));
  label('unfinished-label', counts.unfinished, t('coverage.unfinished', { count: format(counts.unfinished) }));
  label('missing-label', counts.missing, t('coverage.missing', { count: format(counts.missing) }));
  const count = Object.keys(bucket.edits).length;
  $('review').disabled = !count || state.sending;
  $('review').textContent = count ? t('bar.reviewCount', { count }) : t('bar.review');
}

function renderMyPulls() {
  const node = $('my-pulls');
  const submissions = cloud.getSubmissions().slice(0, 5);
  node.hidden = !submissions.length;
  node.replaceChildren(t('myPulls.label'), ...submissions.map(pr => {
    const anchor = make('a', null, `#${pr.pr} · ${projectNames[pr.project]} · ${pr.locale} · ${t('myPulls.state.' + pr.state)}`);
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
          || rows[index].unfinished !== row.unfinished || rows[index].pendingPR !== row.pendingPR
          || JSON.stringify(rows[index].pendingValues) !== JSON.stringify(row.pendingValues)
          || rows[index].publicDraft !== row.publicDraft;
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
  const groups = new Map();
  const overall = emptyCounts();
  const bucket = draftBucket();
  for (const row of state.rows) {
    if (!groups.has(row.group)) groups.set(row.group, emptyCounts());
    const current = status(row, bucket);
    groups.get(row.group)[current]++;
    overall[current]++;
  }
  const ordered = [['', overall], ...[...groups].sort(([a], [b]) => a.localeCompare(b))];
  $('groups').replaceChildren(...ordered.map(([group, counts]) => {
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    const name = group || t('groups.all');
    const button = make('button', 'group');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(state.group === group));
    const breakdown = Object.entries(counts).filter(([key, count]) => key !== 'done' && count > 0)
      .map(([key, count]) => t('groups.statusCount', { status: statusName(key), count })).join(t('groups.separator'));
    const summary = breakdown
      ? t('groups.summaryBreakdown', { done: counts.done, total, breakdown })
      : t('groups.summary', { done: counts.done, total });
    button.title = name + ' · ' + summary;
    const count = make('span', null, `${counts.done.toLocaleString(getUiLang())} / ${total.toLocaleString(getUiLang())}`);
    count.setAttribute('aria-label', summary);
    const bar = make('span', 'coverage-bar');
    bar.setAttribute('aria-hidden', 'true');
    bar.append(...progressSegments(counts));
    button.append(make('span', null, name), count, bar);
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
    && (!query || [row.source, row.label, ...row.values, ...(row.pendingValues ?? []), ...(bucket.edits[row.id]?.after ?? [])]
      .some(value => value?.toLocaleLowerCase().includes(query))));
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  state.page = Math.min(state.page, pages - 1);
  const start = state.page * pageSize;
  $('page-prev').disabled = state.page === 0;
  $('page-next').disabled = state.page >= pages - 1;
  $('page-label').textContent = rows.length ? `${start + 1}–${Math.min(start + pageSize, rows.length)} / ${rows.length}` : t('entries.zeroCount');
  $('entries').replaceChildren(...rows.slice(start, start + pageSize).map(row => {
    const button = make('button', 'entry');
    const entryStatus = status(row, bucket);
    const content = make('span');
    content.append(make('span', 'entry-source', row.source || t('entries.emptySource')), make('span', 'entry-context', row.label));
    button.type = 'button';
    button.setAttribute('aria-pressed', String(state.selected === row));
    button.append(content, make('span', 'status ' + entryStatus, statusName(entryStatus)));
    button.addEventListener('click', () => {
      $('entries').querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      state.selected = row;
      renderEditor();
      if (matchMedia('(max-width: 680px)').matches) $('editor').scrollIntoView({ block: 'nearest' });
    });
    return button;
  }));
  if (!rows.length && state.locale) $('entries').append(make('p', 'empty', t('entries.none')));
}

function pendingPreview(row) {
  const preview = make('section', 'pending-preview');
  preview.setAttribute('aria-label', t('pending.aria'));
  const heading = make('p', 'source-label', t('pending.heading'));
  const body = make('div');
  const link = make('a', 'key-note', t('pending.viewPR', { number: row.pendingPR }));
  link.href = '/pulls/?pr=' + row.pendingPR;
  preview.append(heading, body, link);
  const show = (values, message) => {
    if (values?.length) body.replaceChildren(...values.map(value => make('pre', 'source-text', value || '—')));
    else body.replaceChildren(make('p', 'empty', message));
  };
  show(row.pendingValues, t('pending.loading'));
  const file = state.project === 'classic' ? `classic/${state.locale}.ts` : `${state.project}/${state.locale}.json`;
  const url = `/api/pulls/${row.pendingPR}/translations?` + new URLSearchParams({ file });
  let cached = pendingCatalogs.get(url);
  if (!cached || cached.expires <= Date.now()) {
    cached = { expires: Date.now() + 30000, data: request(url, { cache: 'no-store' })
      .then(({ changes }) => new Map(changes.map(change => [JSON.stringify(change.key), change.proposed?.values]))) };
    pendingCatalogs.set(url, cached);
  }
  cached.data.then(changes => show(changes.get(row.id), t('pending.removed')), () => {
    if (row.pendingValues?.length) heading.textContent = t('pending.headingAtSubmit');
    else show(null, t('pending.unavailable'));
  });
  return preview;
}

function renderEditor() {
  const pane = $('editor');
  const row = state.selected;
  if (!row) {
    pane.replaceChildren(make('p', 'empty', t('editor.empty')));
    return;
  }
  const bucket = draftBucket();
  const draft = bucket.edits[row.id];
  const rowStatus = status(row, bucket);
  const heading = make('div', 'editor-heading');
  heading.append(make('h2', null, row.group), make('span', 'status ' + rowStatus, statusName(rowStatus)));
  pane.replaceChildren(heading, make('p', 'source-label', t('editor.source')), make('pre', 'source-text', row.source));
  if (row.note) pane.append(make('p', 'key-note', row.note));
  if (row.pendingPR) {
    pane.append(pendingPreview(row));
  } else if (row.publicDraft && !draft) {
    pane.append(make('p', 'key-note', t('editor.publicDraft')));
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
    const target = row.plural ? t('editor.pluralForm', { index: index + 1 }) : languageName(state.locale);
    const label = make('label', null, t('editor.translationLabel', { target }));
    label.htmlFor = field.id;
    pane.append(label, field);
    fields.push(field);
  }
  if (unsupported) {
    pane.append(make('p', 'empty', t('editor.unsupportedPlural')));
    return;
  }
  const error = make('p', 'error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const actions = make('div', 'editor-footer');
  const reset = make('button', null, t('editor.resetDraft'));
  const copy = make('button', null, t('editor.copySource'));
  const save = make('button', 'primary', t('editor.saveDraft'));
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
  $('entries').replaceChildren(make('p', 'empty', t('entries.loading')));
  renderEditor();
  renderCoverage();
  try {
    const index = await catalog(indexes[project]);
    if (sequence !== state.load) return;
    const languages = Object.keys(index.languages);
    state.languages = languages;
    locale = languages.includes(locale) ? locale : defaultLocaleFor(project);
    if (!languages.includes(locale)) locale = languages[0];
    renderLocaleOptions();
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
      const group = key.length === 1 && key[0].includes('.') ? key[0].split('.')[0] : key[0];
      return { key, id: JSON.stringify(key), group, source, note: label, values: [values], unfinished: false, label };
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
    $('entries').replaceChildren(make('p', 'empty', t('entries.loadFailed')));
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
  if (state.sending) throw new Error(t('error.waitSubmission'));
  if (!state.locale || project !== state.project || locale !== state.locale) {
    throw new Error(t('error.openLocaleFirst'));
  }
  if (!Array.isArray(entries) || !entries.length || entries.length > 100) throw new Error(t('error.editLimit'));
  const edits = { ...draftBucket().edits };
  const rows = new Map(state.rows.map(row => [row.id, row]));
  const pattern = project === 'classic' ? /%L?(?:[1-9]\d*|n)/g : /\{(?:[A-Za-z_][\w-]*|\d+)\}/g;
  const args = value => (value.match(pattern) ?? []).sort().join('\n');
  const seen = new Set();
  for (const { id, values } of entries) {
    const row = rows.get(id);
    if (!row || seen.has(id)) throw new Error(t('error.invalidEntryId'));
    seen.add(id);
    const forms = row.plural ? state.pluralForms : 1;
    if (!Array.isArray(values) || values.length !== forms
      || values.some(value => typeof value !== 'string' || !value.trim() || value.length > 16000)) {
      throw new Error(t('error.fillAllForms', { source: row.source.slice(0, 60) }));
    }
    if (values.some(value => args(value) !== args(row.source))) {
      throw new Error(t('error.keepPlaceholders', { source: row.source.slice(0, 60) }));
    }
    if (!row.unfinished && JSON.stringify(values) === JSON.stringify(row.values)) throw new Error(t('error.unchanged'));
    edits[id] = { key: row.key, before: { values: row.values, unfinished: row.unfinished }, after: values };
  }
  const count = Object.keys(edits).length;
  if (count > 100) throw new Error(t('error.maxDrafts'));
  writeBucket({ edits });
  renderEntries();
  renderEditor();
  return { saved: entries.length, draftCount: count };
}

async function listLocales({ project } = {}) {
  if (project && !Object.hasOwn(indexes, project)) throw new Error(t('error.unknownProject'));
  return Object.fromEntries(await Promise.all((project ? [project] : Object.keys(indexes)).map(async name => {
    const index = await catalog(indexes[name]);
    return [name, Object.keys(index.languages).map(code => ({ code, name: languageName(code) }))];
  })));
}

async function searchStrings({ project, locale, query = '', component = '', filter = 'missing', offset = 0, limit = 20 }) {
  if (!Object.hasOwn(indexes, project) || typeof locale !== 'string') throw new Error(t('error.selectProjectLocale'));
  if ((project !== state.project || locale !== state.locale) && state.sending) throw new Error(t('error.waitSubmission'));
  if (project !== state.project || locale !== state.locale) {
    const index = await catalog(indexes[project]);
    if (!Object.hasOwn(index.languages, locale)) throw new Error(t('error.localeUnavailable'));
    $('project').value = project;
    await load(project, locale);
  }
  if (project !== state.project || locale !== state.locale) throw new Error(t('error.localeLoadChanged'));
  if (filter !== 'all' && !statusKeys.includes(filter)) throw new Error(t('error.unknownStatus'));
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

applyI18n(document);
mountLanguageSwitcher($('ui-lang'), () => {
  displayNames = new Intl.DisplayNames([getUiLang()], { type: 'language', fallback: 'none' });
  renderLocaleOptions();
  renderCoverage();
  renderMyPulls();
  if (state.locale) renderGroups();
  renderEntries();
  renderEditor();
});

const params = new URLSearchParams(location.search);
const requestedProject = params.get('project');
const initialProject = Object.hasOwn(indexes, requestedProject) ? requestedProject : 'classic';
const authErrorKeys = ['unavailable', 'expired', 'denied', 'failed', 'exchange', 'identity', 'session'];
if (authErrorKeys.includes(params.get('auth'))) notify(t('auth.' + params.get('auth')));
$('project').value = initialProject;
load(initialProject, params.get('locale'));
loadSession();
window.addEventListener('focus', refreshActivity);
setInterval(() => { if (!document.hidden) refreshActivity(); }, 45000);
for (const [id, filter] of [['draft-count', 'draft'], ['pending-label', 'pending']]) {
  $(id).addEventListener('click', () => {
    $('filter').value = filter;
    state.group = '';
    $('search').value = '';
    state.page = 0;
    renderGroups();
    renderEntries();
  });
}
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
    notify(t('notice.loginUnavailable'));
    return;
  }
  if (!state.session.user) {
    location.assign($('login').href);
    return;
  }
  const count = Object.keys(draftBucket().edits).length;
  $('submission-summary').textContent = t('dialog.submitSummary', {
    project: projectNames[state.project], language: languageName(state.locale), count, user: state.session.user.login,
  });
  $('submission-error').hidden = true;
  $('submission').showModal();
});
$('submission').addEventListener('cancel', event => { if (state.sending) event.preventDefault(); });
$('submit').addEventListener('click', async () => {
  const bucket = draftBucket();
  bucket.id ??= crypto.randomUUID().replaceAll('-', '');
  state.sending = true;
  $('submit').disabled = $('cancel').disabled = true;
  $('submit').textContent = t('dialog.creating');
  $('submission-error').hidden = true;
  writeBucket(bucket, false);
  try {
    const draftRevision = await cloud.beforeSubmit(state.project, state.locale);
    const response = await post('/api/submit', {
      project: state.project, locale: state.locale, id: bucket.id, edits: Object.values(bucket.edits), draftRevision,
    });
    if (response.recorded === false) {
      notify(t('notice.prCreatedUnrecorded'), response);
      $('submission').close();
      return;
    }
    writeBucket({ edits: {} }, false);
    cloud.afterSubmit(state.project, state.locale).catch(error => notify(error.message));
    refreshActivity();
    $('submission').close();
    renderEntries();
    renderEditor();
    notify(t('notice.prCreated'), response);
  } catch (error) {
    $('submission-error').textContent = error.message;
    $('submission-error').hidden = false;
    await loadSession();
  } finally {
    state.sending = false;
    $('submit').disabled = $('cancel').disabled = false;
    $('submit').textContent = t('dialog.createPR');
    renderCoverage();
  }
});
