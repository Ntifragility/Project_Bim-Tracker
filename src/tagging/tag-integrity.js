const key = x => JSON.stringify([x.modelId, Number(x.localId)]);
export function effectiveUniqueTag(existing, pending) {
  return pending?.delete ? '' : String(pending?.elementTag ?? existing?.elementTag ?? '').trim();
}
export function validateTrayTags(validate, records, excelTags) {
  const elements = records.filter(row => effectiveUniqueTag(null, row));
  return validate({ elements, excelTags });
}

export function tagConflicts(current, edits = [], registry = false) {
  const changed = new Set(edits.map(key));
  const groups = new Map();
  for (const item of [...current.filter(x => !changed.has(key(x))), ...edits]) {
    const tag = effectiveUniqueTag(null, item).toUpperCase();
    if (!tag || item.delete) continue;
    const id = JSON.stringify([registry ? null : item.modelId, tag]);
    if (!groups.has(id)) groups.set(id, new Map());
    groups.get(id).set(key(item), item);
  }
  return [...groups.values()].filter(g => g.size > 1 &&
    (!changed.size || [...g.keys()].some(k => changed.has(k)))).map(g => [...g.values()]);
}
