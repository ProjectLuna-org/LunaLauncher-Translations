// SPDX-License-Identifier: MPL-2.0
import { qtCatalog } from './catalog.js';

export function catalogType(path) {
  if (/^classic\/(?:template|[a-z]{2,3}(?:[_@][A-Za-z0-9]+)*)\.ts$/.test(path)) return 'classic';
  if (/^neo\/[a-z]{2,3}(?:-[A-Za-z0-9]+)*\.json$/.test(path)) return 'neo';
  if (/^installer\/[a-z]{2,3}(?:-[A-Za-z0-9]+)*\.json$/.test(path)) return 'installer';
  return null;
}

export function classicRows(text) {
  return new Map(Array.from(qtCatalog(text), ([id, message]) => {
    const [group, source, note, plural] = JSON.parse(id);
    const { translation } = message;
    return [id, { group, source, note, plural,
      values: translation?.forms ?? [], unfinished: translation?.unfinished ?? true }];
  }));
}

export function neoRows(text) {
  const rows = new Map();
  function walk(node, path) {
    if (typeof node === 'string' && path.length) {
      const group = path.length === 1 && path[0].includes('.') ? path[0].split('.')[0] : path[0];
      rows.set(JSON.stringify(path), { group, note: path.join('.'), values: [node] });
    } else if (node && typeof node === 'object' && !Array.isArray(node)) {
      for (const [key, value] of Object.entries(node)) walk(value, [...path, key]);
    } else {
      throw new Error('Invalid NeoUI dictionary');
    }
  }
  walk(JSON.parse(text), []);
  return rows;
}

export function translationDiff(type, previous, proposed, references = []) {
  const read = type === 'classic' ? classicRows : neoRows;
  const before = previous === null ? new Map() : read(previous);
  const after = proposed === null ? new Map() : read(proposed);
  const original = new Map();
  for (const text of references) {
    if (text !== null) for (const [key, row] of neoRows(text)) original.set(key, row.values[0]);
  }
  const changes = [];
  for (const key of new Set([...after.keys(), ...before.keys()])) {
    const old = before.get(key);
    const next = after.get(key);
    if (old && next && old.unfinished === next.unfinished && JSON.stringify(old.values) === JSON.stringify(next.values)) continue;
    const { group, source, note, plural } = next ?? old;
    changes.push({ key: JSON.parse(key), group, source: source ?? original.get(key) ?? null, note, plural: Boolean(plural),
      previous: old ? { values: old.values, unfinished: Boolean(old.unfinished) } : null,
      proposed: next ? { values: next.values, unfinished: Boolean(next.unfinished) } : null });
  }
  return changes;
}
