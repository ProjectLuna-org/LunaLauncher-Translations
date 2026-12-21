// SPDX-License-Identifier: MPL-2.0
import { InputError, parseSubmission, validLanguage } from './catalog.js';
import { github, upstream } from './github.js';
import { classicRows, neoRows } from './translation-diff.js';

const scope = (project, locale) => {
  if (!validLanguage(project, locale)) throw new InputError('请选择有效的语言。', 400);
};
const tokenID = /^[0-9a-f]{32}$/;
const repo = '/repos/' + upstream;
const textEncoder = new TextEncoder();

async function hashKeys(edits) {
  return Promise.all(edits.map(async ({ key }) => {
    const hash = await crypto.subtle.digest('SHA-256', textEncoder.encode(JSON.stringify(key)));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  }));
}

export async function loadDrafts(db, user) {
  const [drafts, submissions] = await Promise.all([
    db.prepare('SELECT project, locale, revision, edits FROM drafts WHERE user_id=?').bind(user.id).all(),
    db.prepare('SELECT pr, project, locale, state FROM submissions WHERE user_id=? ORDER BY pr DESC LIMIT 25').bind(user.id).all(),
  ]);
  return { drafts: drafts.results.map(item => ({ ...item, edits: JSON.parse(item.edits) })), submissions: submissions.results };
}

export async function storeDraft(db, user, payload) {
  const { project, locale, revision = null, edits, accountID } = payload ?? {};
  scope(project, locale);
  if (accountID !== user.id) throw new InputError('登录账户已变更，请刷新后再保存。', 409);
  if ((revision !== null && (typeof revision !== 'string' || !tokenID.test(revision))) || !Array.isArray(edits)) {
    throw new InputError('草稿格式无效。');
  }
  if (edits.length) parseSubmission({ project, locale, edits, id: '0'.repeat(32) });
  const next = crypto.randomUUID().replaceAll('-', '');
  const markers = JSON.stringify(await hashKeys(edits));
  // An empty row keeps its revision so an older browser cannot resurrect a submitted draft.
  const clearOrWrite = db.prepare(`UPDATE drafts SET revision=?, edits=?, markers=?
    WHERE user_id=? AND project=? AND locale=? AND revision=?`);
  const result = revision
    ? await clearOrWrite.bind(next, JSON.stringify(edits), markers, user.id, project, locale, revision).run()
    : await db.prepare('INSERT OR IGNORE INTO drafts VALUES(?,?,?,?,?,?)')
      .bind(user.id, project, locale, next, JSON.stringify(edits), markers).run();
  if (!result.meta.changes) throw new InputError('云端草稿已在别处更新。本机草稿仍在，刷新后可同步。', 409);
  return { revision: next };
}

export async function recordSubmission(db, session, submission, pr, draftRevision) {
  if (!db) return;
  const { project, locale, edits } = submission;
  const markers = JSON.stringify(await hashKeys(edits));
  const batch = [db.prepare(`INSERT OR IGNORE INTO submissions(pr,user_id,project,locale,markers,keys_json,submitted_edits)
      VALUES(?,?,?,?,?,?,?)`).bind(pr.number, session.user.id, project, locale, markers,
      JSON.stringify(edits.map(edit => JSON.stringify(edit.key))), JSON.stringify(edits))];
  if (typeof draftRevision === 'string' && tokenID.test(draftRevision)) {
    batch.push(db.prepare(`UPDATE drafts SET revision=?, edits='[]', markers='[]'
      WHERE user_id=? AND project=? AND locale=? AND revision=? AND edits=?`)
      .bind(crypto.randomUUID().replaceAll('-', ''), session.user.id, project, locale, draftRevision, JSON.stringify(edits)));
  }
  await db.batch(batch);
}

export async function markMerge(db, number, sha) {
  if (!db) return;
  await db.prepare("UPDATE submissions SET state='merged', merge_sha=?, merged_at=? WHERE pr=?")
    .bind(sha, new Date().toISOString(), number).run();
}

async function refreshSubmissions(db, project, locale, token) {
  const now = Date.now();
  const stale = await db.prepare(`SELECT pr FROM submissions
    WHERE project=? AND locale=? AND state <> 'merged' AND checked_at < ?
    ORDER BY checked_at LIMIT 5`).bind(project, locale, now - 45000).all();
  await Promise.allSettled(stale.results.map(async ({ pr }) => {
    // Claim status checks across visitors to avoid repeatedly polling GitHub for the same PR.
    const claimed = await db.prepare('UPDATE submissions SET checked_at=? WHERE pr=? AND checked_at < ?')
      .bind(now, pr, now - 45000).run();
    if (!claimed.meta.changes) return;
    const data = await github(token, `${repo}/pulls/${pr}`);
    await db.prepare("UPDATE submissions SET state=?, merge_sha=?, merged_at=? WHERE pr=? AND checked_at=? AND state <> 'merged'")
      .bind(data.merged_at ? 'merged' : data.state, data.merged_at ? data.merge_commit_sha : null, data.merged_at, pr, now).run();
  }));
}

async function mergedValues(requestURL, project, locale, latest, keys) {
  if (!latest) return null;
  const url = new URL('/__catalog_cache/' + project + '/' + locale + '/' + latest.merge_sha, requestURL);
  const cache = globalThis.caches?.default;
  const cached = await cache?.match(url.href);
  if (cached) return cached.json();
  const file = project === 'classic' ? `classic/${locale}.ts` : `${project}/${locale}.json`;
  // Read the current default branch so a later correction wins over the archived submission.
  const source = `https://raw.githubusercontent.com/${upstream}/main/${file}?merged=${latest.merge_sha}`;
  let response = await fetch(source, { redirect: 'manual' });
  if (!response.ok) {
    response = await fetch(`https://raw.githubusercontent.com/${upstream}/${latest.merge_sha}/${file}`, { redirect: 'manual' });
  }
  if (!response.ok) return null;
  const read = project === 'classic' ? classicRows : neoRows;
  const rows = read(await response.text());
  const result = keys.flatMap(key => {
    const row = rows.get(key);
    return row ? [[key, row.values, Boolean(row.unfinished)]] : [];
  });
  if (cache) {
    try { await cache.put(url.href, Response.json(result, { headers: { 'Cache-Control': 'public, max-age=60' } })); } catch {}
  }
  return result;
}

export async function translationActivity(db, requestURL, project, locale, session) {
  scope(project, locale);
  await refreshSubmissions(db, project, locale, session?.token);
  const [drafts, proposals, latest, merged] = await Promise.all([
    db.prepare(`SELECT DISTINCT value AS marker FROM drafts, json_each(markers)
      WHERE project=? AND locale=?`).bind(project, locale).all(),
    db.prepare(`WITH pending AS (
      SELECT marker.value AS marker, MIN(pr) AS pr
      FROM submissions, json_each(markers) AS marker
      WHERE project=? AND locale=? AND state='open' GROUP BY marker.value
    )
    SELECT pending.marker, pending.pr, json_extract(submissions.submitted_edits, '$[' || marker.key || '].after') AS preview
    FROM pending JOIN submissions ON submissions.pr=pending.pr
      JOIN json_each(submissions.markers) AS marker ON marker.value=pending.marker`).bind(project, locale).all(),
    db.prepare(`SELECT merge_sha FROM submissions WHERE project=? AND locale=? AND state='merged'
      ORDER BY merged_at DESC LIMIT 1`).bind(project, locale).first(),
    db.prepare(`SELECT DISTINCT value AS key FROM submissions, json_each(keys_json)
      WHERE project=? AND locale=? AND state='merged'`).bind(project, locale).all(),
  ]);
  let published = null;
  try { published = await mergedValues(requestURL, project, locale, latest, merged.results.map(row => row.key)); } catch {}
  const recent = session ? (await db.prepare(
    'SELECT pr, project, locale, state FROM submissions WHERE user_id=? ORDER BY pr DESC LIMIT 5').bind(session.user.id).all()).results : [];
  const pending = proposals.results.map(({ marker, pr, preview }) => ({ marker, pr, values: JSON.parse(preview) }));
  return { drafts: drafts.results.map(row => row.marker), pending, published, recent };
}
