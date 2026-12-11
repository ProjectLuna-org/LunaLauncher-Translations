// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { loadDrafts, markMerge, recordSubmission, storeDraft, translationActivity } from '../server/drafts.js';

test('D1 drafts, public markers, submitted PR and authoritative merged translation', async t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(readFileSync(new URL('../migrations/0001_drafts.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../migrations/0002_submission_snapshot.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) {
      const statement = database.prepare(sql);
      return { bind(...args) {
        return {
          all: async () => ({ results: statement.all(...args) }),
          first: async () => statement.get(...args) ?? null,
          run: async () => ({ meta: { changes: statement.run(...args).changes } }),
        };
      } };
    },
    batch: statements => Promise.all(statements.map(statement => statement.run())),
  };
  const author = { id: 12 };
  const other = { id: 13 };
  const edit = { key: ['system', 'welcome'], before: { values: ['旧'], unfinished: false }, after: ['草稿内容'] };
  const draft = { project: 'neo', locale: 'zh-CN', accountID: author.id, edits: [edit] };
  const activity = () => translationActivity(db, 'https://i18n.sirrus.cc/api/translation-activity', 'neo', 'zh-CN');
  const { revision } = await storeDraft(db, author, draft);
  await assert.rejects(storeDraft(db, other, draft), { status: 409 });
  await assert.rejects(storeDraft(db, author, draft), { status: 409 });
  assert.deepEqual((await loadDrafts(db, author)).drafts[0].edits, [edit]);
  assert.equal((await loadDrafts(db, other)).drafts.length, 0);
  const shared = await activity();
  assert.equal(shared.drafts.length, 1);
  assert.match(shared.drafts[0], /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(shared).includes(edit.after[0]));

  const mainSha = 'd'.repeat(40);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (new URL(url).hostname === 'api.github.com') return Response.json({ state: 'open', merged_at: null });
    assert.ok(url.includes('/main/neo/zh-CN.json'));
    return Response.json({ system: { welcome: '合并后的实际译文' } });
  });
  await recordSubmission(db, { user: author }, draft, { number: 5 }, revision);
  assert.deepEqual(JSON.parse(database.prepare('SELECT submitted_edits FROM submissions WHERE pr=5').get().submitted_edits), [edit]);
  assert.deepEqual((await loadDrafts(db, author)).drafts[0].edits, []);
  await assert.rejects(storeDraft(db, author, { ...draft, revision }), { status: 409 });
  const opened = await activity();
  assert.deepEqual(opened.pending, [{ marker: shared.drafts[0], pr: 5, values: [edit.after[0]] }]);
  assert.equal(opened.drafts.length, 0);
  assert.equal(opened.published, null);
  await markMerge(db, 5, mainSha);
  const merged = await activity();
  assert.deepEqual(merged.pending, []);
  assert.deepEqual(merged.published, [[JSON.stringify(edit.key), ['合并后的实际译文'], false]]);
  assert.equal((await loadDrafts(db, author)).submissions[0].state, 'merged');
  assert.equal(requests.length, 2);
});
