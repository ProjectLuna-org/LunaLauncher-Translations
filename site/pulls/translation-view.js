// SPDX-License-Identifier: MPL-2.0
export function showTranslations(container, changes, el, edit) {
  if (!changes.length) {
    container.replaceChildren(el('p', '这个文件没有词条内容变更。', 'empty'));
    return;
  }
  const workspace = el('div', null, 'workspace translation-review');
  const groups = el('aside', null, 'groups');
  groups.setAttribute('aria-label', '变更组件');
  const groupList = el('div', null, 'translation-groups');
  groups.append(el('h2', '组件'), groupList);
  const entries = el('section', null, 'entries');
  entries.setAttribute('aria-label', '变更词条');
  const filters = el('div', null, 'filters');
  const search = el('input');
  search.type = 'search';
  search.placeholder = '搜索原文、译文或键…';
  search.setAttribute('aria-label', '搜索变更词条');
  filters.append(search);
  const list = el('div', null, 'entry-list');
  const pagination = el('footer', null, 'pagination');
  const range = el('span');
  const previousPage = el('button', '‹');
  const nextPage = el('button', '›');
  previousPage.setAttribute('aria-label', '上一页');
  nextPage.setAttribute('aria-label', '下一页');
  pagination.append(range, previousPage, nextPage);
  entries.append(filters, list, pagination);
  const pane = el('section', null, 'editor');
  pane.setAttribute('aria-label', '词条对照');
  workspace.append(groups, entries, pane);
  container.replaceChildren(workspace);

  const counts = new Map();
  for (const row of changes) counts.set(row.group, (counts.get(row.group) ?? 0) + 1);
  let group = '';
  let page = 0;
  const pageSize = 45;
  let activeRow;
  let activeButton;

  const label = row => {
    if (!row.proposed) return ['已删除', 'removed'];
    if (!row.previous) return ['新增词条', 'done'];
    if (!row.previous.values.some(value => value.trim()) && row.proposed.values.some(value => value.trim())) return ['新增译文', 'done'];
    if (row.previous.unfinished !== row.proposed.unfinished
        && JSON.stringify(row.previous.values) === JSON.stringify(row.proposed.values)) return ['状态变更', 'unfinished'];
    return ['已修改', 'draft'];
  };

  function side(title, version, plural) {
    const box = el('section', null, 'translation-side');
    const titleEl = el('h3', title);
    const state = !version ? '无此词条' : !version.values.some(value => value.trim()) ? '未翻译'
      : version.unfinished ? '待核对' : '已翻译';
    titleEl.append(el('span', state, 'pull-meta'));
    box.append(titleEl);
    const values = version?.values.length ? version.values : [''];
    for (const [index, value] of values.entries()) {
      if (plural) box.append(el('p', '复数形式 ' + (index + 1), 'pull-meta'));
      box.append(el('pre', value || '—', 'source-text'));
    }
    return box;
  }

  function select(row, button) {
    activeButton?.setAttribute('aria-pressed', 'false');
    activeRow = row;
    activeButton = button;
    pane.replaceChildren();
    if (!row) {
      pane.append(el('p', '没有符合条件的词条。', 'empty'));
      return;
    }
    button.setAttribute('aria-pressed', 'true');
    const [name, style] = label(row);
    const heading = el('div', null, 'editor-heading');
    heading.append(el('h2', row.group), el('span', name, 'status ' + style));
    const pair = el('div', null, 'translation-pair');
    pair.append(side('旧译文', row.previous, row.plural), side('新译文', row.proposed, row.plural));
    pane.append(heading, el('p', '原文', 'source-label'),
      el('pre', row.source ?? '没有可用的参考原文。', 'source-text'));
    if (row.note) pane.append(el('p', row.note, 'key-note'));
    pane.append(pair);
    if (edit && row.proposed && row.proposed.values.length) {
      const button = el('button', '编辑新译文', 'translation-edit');
      button.addEventListener('click', () => edit(row));
      pane.append(button);
    }
  }

  function renderEntries() {
    const term = search.value.trim().toLocaleLowerCase();
    const displayed = changes.filter(row => (!group || row.group === group)
      && (!term || [row.source, row.group, row.note, ...(row.previous?.values ?? []), ...(row.proposed?.values ?? [])]
        .some(value => value?.toLocaleLowerCase().includes(term))));
    const start = page * pageSize;
    const end = Math.min(start + pageSize, displayed.length);
    range.textContent = displayed.length ? `${start + 1}–${end} / ${displayed.length}` : '0 条词条';
    previousPage.disabled = page === 0;
    nextPage.disabled = end >= displayed.length;
    const fragment = document.createDocumentFragment();
    let selectedButton;
    for (const row of displayed.slice(start, end)) {
      const button = el('button', null, 'entry');
      const text = el('span');
      text.append(el('span', row.source || row.note || '（空原文）', 'entry-source'),
        el('span', row.group, 'entry-context'));
      const [name, style] = label(row);
      button.append(text, el('span', name, 'status ' + style));
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => select(row, button));
      if (!selectedButton || row === activeRow) selectedButton = { row, button };
      fragment.append(button);
    }
    list.replaceChildren(fragment);
    list.scrollTop = 0;
    select(selectedButton?.row, selectedButton?.button);
  }

  for (const [name, count] of [['', changes.length], ...counts]) {
    const button = el('button', null, 'group');
    button.append(el('span', name || '全部组件'), el('span', count));
    button.setAttribute('aria-pressed', String(!name));
    button.addEventListener('click', () => {
      groupList.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      group = name;
      page = 0;
      renderEntries();
    });
    groupList.append(button);
  }
  search.addEventListener('input', () => { page = 0; renderEntries(); });
  previousPage.addEventListener('click', () => { page--; renderEntries(); });
  nextPage.addEventListener('click', () => { page++; renderEntries(); });
  renderEntries();
}
