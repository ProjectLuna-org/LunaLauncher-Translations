// SPDX-License-Identifier: MPL-2.0
import { SaxesParser } from 'saxes';

const qtArgs = /%L?(?:[1-9]\d*|n)/g;
const vueArgs = /\{(?:[A-Za-z_][\w-]*|\d+)\}/g;
const forbiddenKey = new Set(['__proto__', 'prototype', 'constructor']);

export class InputError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

export function validLanguage(project, locale) {
  const language = project === 'classic' ? /^[a-z]{2,3}(?:[_@][A-Za-z0-9]+)*$/ : /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/;
  return ['classic', 'neo', 'installer'].includes(project) && typeof locale === 'string' && locale.length <= 30
    && language.test(locale) && !(project === 'classic' && locale === 'template');
}

export function parseSubmission(body) {
  const { project, locale, id, edits } = body ?? {};
  if (!validLanguage(project, locale) || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || !Array.isArray(edits)
      || edits.length < 1 || edits.length > 100) {
    throw new InputError('请选择语言，每次提交 1 到 100 条译文。');
  }
  const seen = new Set();
  for (const entry of edits) {
    const { key, before, after } = entry ?? {};
    const keyOk = Array.isArray(key) && (project === 'classic'
      ? key.length === 4 && key.slice(0, 3).every(part => typeof part === 'string') && typeof key[3] === 'boolean'
      : key.length > 0 && key.length <= 12 && key.every(part => typeof part === 'string' && part && !forbiddenKey.has(part)));
    if (!keyOk || !Array.isArray(before?.values) || typeof before.unfinished !== 'boolean'
        || !Array.isArray(after) || !after.length || after.length > 6
        || !after.every(value => typeof value === 'string' && value.trim() && value.length <= 16000
          && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(value))) {
      throw new InputError('译文格式无效，请检查内容。');
    }
    const keyId = JSON.stringify(key);
    if (seen.has(keyId)) throw new InputError('同一词条不能重复提交。');
    seen.add(keyId);
  }
  return { project, locale, id, edits };
}

function checkEdit(edit, values, unfinished, source, placeholders) {
  if (JSON.stringify(values) !== JSON.stringify(edit.before.values) || unfinished !== edit.before.unfinished) {
    throw new InputError('该词条在 GitHub 上已更新。请刷新词条后对照修改。', 409);
  }
  const args = value => (value.match(placeholders) ?? []).sort().join('\n');
  if (edit.after.some(value => args(value) !== args(source))) {
    throw new InputError('译文中的占位符需要与原文一致。');
  }
}

function xml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;');
}

export function qtCatalog(source) {
  const messages = new Map();
  const stack = [];
  let context = '';
  let message;
  let openStart;
  const parser = new SaxesParser();
  parser.on('opentagstart', () => { openStart = source.lastIndexOf('<', parser.position - 1); });
  parser.on('opentag', tag => {
    const parent = stack.at(-1)?.name;
    stack.push({ name: tag.name, start: openStart, text: '' });
    if (tag.name === 'message' && parent === 'context') {
      message = { source: '', comment: '', plural: tag.attributes.numerus === 'yes' };
    }
    if (tag.name === 'translation' && parent === 'message') {
      message.translation = { forms: [], unfinished: Boolean(tag.attributes.type), start: openStart };
    }
  });
  const text = value => { if (stack.length) stack.at(-1).text += value; };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', tag => {
    const { text: value } = stack.pop();
    const parent = stack.at(-1)?.name;
    if (tag.name === 'name' && parent === 'context') context = value;
    if (tag.name === 'source' && parent === 'message') message.source = value;
    if (tag.name === 'comment' && parent === 'message') message.comment = value;
    if (tag.name === 'numerusform' && parent === 'translation') message.translation.forms.push(value);
    if (tag.name === 'translation' && parent === 'message') {
      if (!message.translation.forms.length) message.translation.forms.push(value);
      message.translation.end = parser.position;
    }
    if (tag.name === 'message' && parent === 'context') {
      const id = JSON.stringify([context, message.source, message.comment, message.plural]);
      if (messages.has(id)) throw new Error('Duplicate Qt message');
      messages.set(id, message);
    }
  });
  parser.write(source).close();
  return messages;
}

export function patchClassic(source, edits) {
  const messages = qtCatalog(source);
  const sizes = new Set();
  for (const { plural, translation } of messages.values()) {
    if (plural && translation && !translation.unfinished && translation.forms.every(Boolean)) sizes.add(translation.forms.length);
  }
  const pluralForms = sizes.size === 1 ? sizes.values().next().value : null;
  const changes = [];
  for (const edit of edits) {
    const message = messages.get(JSON.stringify(edit.key));
    if (!message?.translation) throw new InputError('该词条在 GitHub 上已移动或删除。', 409);
    const { start, end, forms, unfinished } = message.translation;
    if (edit.after.length !== (message.plural ? pluralForms : 1)) {
      throw new InputError('译文的复数形式数量不匹配。');
    }
    checkEdit(edit, forms, unfinished, message.source, qtArgs);
    if (!unfinished && JSON.stringify(forms) === JSON.stringify(edit.after)) continue;
    const value = message.plural
      ? '\n' + edit.after.map(form => `                <numerusform>${xml(form)}</numerusform>\n`).join('') + '            '
      : xml(edit.after[0]);
    changes.push({ start, end, value: `<translation>${value}</translation>` });
  }
  let result = source;
  for (const { start, end, value } of changes.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + value + result.slice(end);
  }
  return result;
}

function getKey(data, key) {
  return key.reduce((value, part) => value && typeof value === 'object' && Object.hasOwn(value, part)
    ? value[part] : undefined, data);
}

export function patchNeo(source, references, edits) {
  const data = JSON.parse(source);
  for (const edit of edits) {
    const original = references.map(reference => getKey(reference, edit.key)).find(value => typeof value === 'string');
    const existing = getKey(data, edit.key);
    if (typeof original !== 'string' || (existing !== undefined && typeof existing !== 'string')) {
      throw new InputError('该词条在 GitHub 上已移动或删除。', 409);
    }
    if (edit.after.length !== 1) throw new InputError('JSON 词条只能提交一个译文。');
    checkEdit(edit, [existing ?? null], false, original, vueArgs);
    let node = data;
    for (const part of edit.key.slice(0, -1)) {
      if (!Object.hasOwn(node, part)) node[part] = {};
      if (!node[part] || typeof node[part] !== 'object' || Array.isArray(node[part])) {
        throw new InputError('该词条的分组在 GitHub 上已变更。', 409);
      }
      node = node[part];
    }
    node[edit.key.at(-1)] = edit.after[0];
  }
  return JSON.stringify(data, null, 2) + '\n';
}
