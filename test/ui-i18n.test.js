// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { MESSAGES, UI_LANGS, normalizeUiLang, setUiLang, t } from '../site/ui-i18n.js';
import { draftCloud } from '../site/draft-cloud.js';

function placeholders(text) {
  return [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
}

test('all UI locales define the exact same keys and placeholders', () => {
  const codes = UI_LANGS.map(item => item.code);
  assert.deepEqual(codes, ['zh-CN', 'en-US', 'ja-JP', 'ru-RU']);
  const baseKeys = Object.keys(MESSAGES['zh-CN']).sort();
  for (const code of codes) {
    assert.ok(Object.hasOwn(MESSAGES, code), `missing locale ${code}`);
    assert.deepEqual(Object.keys(MESSAGES[code]).sort(), baseKeys, `key mismatch for ${code}`);
    for (const key of baseKeys) {
      assert.ok(MESSAGES[code][key].trim().length > 0, `empty translation ${code}.${key}`);
      assert.deepEqual(
        placeholders(MESSAGES[code][key]),
        placeholders(MESSAGES['zh-CN'][key]),
        `placeholder mismatch for ${code}.${key}`,
      );
    }
  }
});

test('normalizeUiLang maps Chinese, Japanese, Russian, and defaults others to English', () => {
  assert.equal(normalizeUiLang('zh-TW'), 'zh-CN');
  assert.equal(normalizeUiLang('zh_CN'), 'zh-CN');
  assert.equal(normalizeUiLang('ja'), 'ja-JP');
  assert.equal(normalizeUiLang('ja-JP'), 'ja-JP');
  assert.equal(normalizeUiLang('ru'), 'ru-RU');
  assert.equal(normalizeUiLang('ru_RU'), 'ru-RU');
  assert.equal(normalizeUiLang('en-GB'), 'en-US');
  assert.equal(normalizeUiLang('de-DE'), 'en-US');
  assert.equal(normalizeUiLang(''), 'en-US');
});

test('t interpolates placeholders across languages', () => {
  setUiLang('ja-JP');
  assert.equal(t('bar.reviewCount', { count: 3 }), 'PR を提出 (3)');
  setUiLang('ru-RU');
  assert.equal(t('bar.reviewCount', { count: 3 }), 'Отправить PR (3)');
  setUiLang('en-US');
  assert.equal(t('bar.reviewCount', { count: 3 }), 'Submit PR (3)');
  setUiLang('zh-CN');
  assert.equal(t('bar.reviewCount', { count: 3 }), '提交 PR (3)');
});

test('draftCloud preserves and syncs guest drafts on login even when account has an existing revision', async () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  };
  const guestEdit = { key: ['menu', 'welcome'], before: { values: ['Hi'], unfinished: false }, after: ['Привет'] };
  const posted = [];
  const cloud = draftCloud(
    async () => ({
      drafts: [{ project: 'neo', locale: 'ru-RU', revision: 3, edits: [] }],
      submissions: [],
    }),
    async (url, body) => {
      posted.push({ url, body });
      return { revision: 4 };
    },
    () => {},
  );
  cloud.write('neo', 'ru-RU', { edits: { '["menu","welcome"]': guestEdit } });
  await cloud.useAccount({ id: 99, login: 'tester' });
  await cloud.beforeSubmit('neo', 'ru-RU');
  const bucket = cloud.bucket('neo/ru-RU');
  assert.ok(bucket && Object.hasOwn(bucket.edits, '["menu","welcome"]'));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.revision, 3);
  assert.equal(posted[0].body.edits.length, 1);
  assert.equal(storage.get('luna-translations-drafts-v1'), undefined);
});
