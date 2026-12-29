const key = x => JSON.stringify([x.modelId, Number(x.localId)]);
export function effectiveUniqueTag(existing, pending) {
  return pending?.delete ? '' : String(pending?.elementTag ?? existing?.elementTag ?? '').trim();
}
// The shared JS and WASM validators call their identity slot componentId.
// Supply a temporary projection of the tray tag. Never persist this mapping.
export function validateTrayTags(validate, records, excelTags) {
  const elements = records.filter(row => effectiveUniqueTag(null, row));
  const result = validate({
    elements: elements.map(row => ({ ...row, componentId: effectiveUniqueTag(null, row) })),
    excelTags,
  });
  // Cross-file duplicates are allowed. Recompute within each loaded IFC.
  const errors = result.errors.filter(issue => issue.code !== 'duplicate-component-id');
  for (const items of tagConflicts(elements)) {
    const tag = items[0].elementTag;
    errors.push({code:'duplicate-unique-tag', tag, items, message:'Duplicate UNIQUE TAG · ' + tag});
  }
  return { ...result, errors, valid: !errors.length, counts: {...result.counts, errors: errors.length} };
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
