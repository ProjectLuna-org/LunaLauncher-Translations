// SPDX-License-Identifier: MPL-2.0
import { t } from './ui-i18n.js?v=1';

export function draftCloud(request, post, onChange) {
  const localKey = 'luna-translations-drafts-v1';
  let owner = null;
  let generation = 0;
  let drafts = read(localKey);
  let revisions = {};
  let submissions = [];
  let ready = Promise.resolve();
  const writes = new Map();

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}; } catch { return {}; }
  }
  function persist() {
    try { localStorage.setItem(owner ? localKey + ':' + owner : localKey, JSON.stringify(drafts)); }
    catch { onChange(t('error.localStorageFailed')); }
  }

  function queue(project, locale, edits) {
    if (!owner) return Promise.resolve(null);
    const key = project + '/' + locale;
    const version = generation;
    const accountID = owner;
    const task = (writes.get(key) ?? ready).catch(() => {}).then(async () => {
      if (version !== generation) throw new Error(t('error.accountChanged'));
      await ready;
      const { revision } = await post('/api/drafts', { project, locale, edits, accountID, revision: revisions[key] ?? null });
      if (version === generation) revisions[key] = revision;
      return revision;
    });
    writes.set(key, task);
    task.catch(error => {
      if (version === generation) onChange(error.message);
    });
    return task;
  }

  async function useAccount(user) {
    const id = user?.id ?? null;
    if (id === owner) return ready;
    const fromGuest = owner === null ? drafts : {};
    const version = ++generation;
    owner = id;
    writes.clear();
    revisions = {};
    submissions = [];
    drafts = read(id ? localKey + ':' + id : localKey);
    if (!owner) {
      ready = Promise.resolve();
      onChange();
      return;
    }
    ready = request('/api/drafts').then(data => {
      if (version !== generation) return;
      submissions = data.submissions;
      for (const row of data.drafts) {
        const key = row.project + '/' + row.locale;
        revisions[key] = row.revision;
        if ((!drafts[key] || !drafts[key].unsynced) && row.edits.length) {
          const id = drafts[key]?.id;
          drafts[key] = { edits: Object.fromEntries(row.edits.map(edit => [JSON.stringify(edit.key), edit])) };
          if (id) drafts[key].id = id;
        } else if (drafts[key] && !row.edits.length && !writes.has(key)) {
          // A submission from another device may already have cleared this bucket.
          const submitted = submissions.some(pr => pr.project === row.project && pr.locale === row.locale);
          if (submitted && !drafts[key].unsynced) delete drafts[key];
        }
      }
      const mergedKeys = [];
      for (const [key, bucket] of Object.entries(fromGuest)) {
        const guestEdits = bucket?.edits && typeof bucket.edits === 'object' ? bucket.edits : {};
        const guestIds = Object.keys(guestEdits);
        if (!guestIds.length) continue;
        const merged = drafts[key]?.edits && typeof drafts[key].edits === 'object' ? { ...drafts[key].edits } : {};
        for (const editId of guestIds) {
          if (Object.keys(merged).length >= 100 && !Object.hasOwn(merged, editId)) break;
          merged[editId] = guestEdits[editId];
        }
        drafts[key] = { ...(drafts[key] ?? {}), edits: merged, unsynced: true };
        mergedKeys.push(key);
      }
      if (mergedKeys.length) {
        const remainingGuest = { ...fromGuest };
        for (const key of mergedKeys) delete remainingGuest[key];
        try {
          if (Object.keys(remainingGuest).length) localStorage.setItem(localKey, JSON.stringify(remainingGuest));
          else localStorage.removeItem(localKey);
        } catch {}
      }
      persist();
      onChange();
      for (const [key, bucket] of Object.entries(drafts)) {
        if (bucket.unsynced && !writes.has(key)) {
          const [project, locale] = key.split('/');
          queue(project, locale, Object.values(bucket.edits)).then(() => {
            if (drafts[key] === bucket) { delete bucket.unsynced; persist(); }
          }).catch(() => {});
        }
      }
    });
    ready.catch(error => { if (version === generation) onChange(error.message); });
    return ready;
  }

  function write(project, locale, bucket, sync = true) {
    const key = project + '/' + locale;
    const edits = Object.values(bucket.edits);
    if (edits.length) drafts[key] = bucket;
    else delete drafts[key];
    if (sync && owner && edits.length) bucket.unsynced = true;
    persist();
    if (!sync) {
      if (!edits.length) writes.delete(key);
      return;
    }
    queue(project, locale, edits).then(() => {
      if (drafts[key] === bucket) { delete bucket.unsynced; persist(); }
    }).catch(() => {});
  }

  async function beforeSubmit(project, locale) {
    const key = project + '/' + locale;
    await ready;
    await writes.get(key);
    return revisions[key];
  }

  async function afterSubmit(project, locale) {
    const key = project + '/' + locale;
    const version = generation;
    const data = await request('/api/drafts');
    if (version !== generation) return;
    submissions = data.submissions;
    const remote = data.drafts.find(row => row.project === project && row.locale === locale);
    revisions[key] = remote?.revision;
    if (remote?.edits.length) {
      drafts[key] = { edits: Object.fromEntries(remote.edits.map(edit => [JSON.stringify(edit.key), edit])) };
      persist();
    }
    onChange();
  }
  return { useAccount, write, beforeSubmit, afterSubmit, bucket: key => drafts[key],
    getSubmissions: () => submissions, setSubmissions: next => { submissions = next; } };
}

const hashes = new Map();
const bytes = new TextEncoder();
export async function markActivity(rows, activity) {
  const drafts = new Set(activity.drafts);
  const pending = new Map(activity.pending.map(row => [row.marker, row]));
  const published = new Map((activity.published ?? []).map(([key, values, unfinished]) => [key, { values, unfinished }]));
  await Promise.all(rows.map(async row => {
    let key;
    if (drafts.size || pending.size) {
      if (!hashes.has(row.id)) {
        hashes.set(row.id, crypto.subtle.digest('SHA-256', bytes.encode(row.id)).then(digest =>
          Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')));
      }
      key = await hashes.get(row.id);
    }
    row.publicDraft = drafts.has(key);
    row.pendingPR = pending.get(key)?.pr;
    row.pendingValues = pending.get(key)?.values;
    if (published.has(row.id)) Object.assign(row, published.get(row.id));
  }));
}
