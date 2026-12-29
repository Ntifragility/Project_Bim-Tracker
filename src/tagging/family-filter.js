const norm = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

function values(r) {
  const map = new Map(Object.entries({
    Family: r.family, Type: r.typeName, Model: r.modelName, Level: r.storey,
    SUB_TIPO: r.subTipo, PLANO: r.plano, Material: r.tipoMaterial, Tension: r.tension,
    'ESC/ACC': r.escAcc, 'System Tag': r.systemTag,
  }));
  if (r.dimensionSource === 'pset') {
    for (const key of ['width','height','diameter']) {
      const n = r.dimensionsMm?.[key];
      if (Number.isFinite(n)) map.set(key + ' (mm)', Number(n.toFixed(3)));
    }
  }
  for (const [group, props] of Object.entries(r.properties || {})) {
    if (['Identity','Dimensions','CCP_TRAY_SYSTEM'].includes(group)) continue;
    for (const [name, value] of Object.entries(props || {})) {
      map.set(group + ' / ' + name, value);
    }
  }
  return map;
}

export function familyPreview(rows, ref, keys) {
  const source = values(ref);
  const fields = Array.from(source, ([key,value]) => ({ key, value, seen: new Set() }));
  const matches = [];
  const valid = keys.length && keys.every(key => norm(source.get(key)));
  if (valid) for (const row of rows) {
    if (row.ifcClassUpper !== ref.ifcClassUpper) continue;
    const data = values(row);
    if (!keys.every(key => norm(data.get(key)) === norm(source.get(key)))) continue;
    matches.push(row);
    for (const f of fields) f.seen.add(norm(data.get(f.key)));
  }
  return { matches, fields: fields.map(({key,value,seen}) => ({key,value,distinct:seen.size})) };
}

export function sameSelection(rows, map = {}) {
  return rows.length > 0 && rows.length === Object.values(map).reduce((n, ids) => n + ids.size, 0)
    && rows.every(r => map[r.modelId]?.has(Number(r.localId)));
}

export function splitTagged(rows, lookup, field = 'elementTag') {
  if (field !== 'elementTag' && field !== 'systemTag') throw new TypeError('Unknown tag field');
  const free = [], tags = [];
  for (const row of rows) {
    const a = lookup(row);
    const tag = a?.delete ? '' : String(a?.[field] ?? '').trim();
    if (tag) tags.push(tag);
    else free.push(row);
  }
  return { free, tags };
}

// Compare examples before applying the filters. A class-wide constant is
// shared but cannot distinguish a subtype within that IFC class.
export function compareExamples(rows, examples) {
  const sample = examples.map(values);
  const keys = new Set(sample.flatMap(m => [...m.keys()]));
  const fields = [...keys].map(key => {
    const value = sample[0].get(key);
    const token = norm(value);
    const varies = sample.some(m => norm(m.get(key)) !== token);
    return { key, value, varies, shared: !!token && !varies, token, count: 0 };
  });
  const common = fields.filter(f => f.shared);
  for (const row of rows) {
    if (row.ifcClassUpper !== examples[0].ifcClassUpper) continue;
    const data = values(row);
    for (const f of common) if (norm(data.get(f.key)) === f.token) f.count++;
  }
  return fields.filter(f => f.shared || f.varies).sort((a,b) =>
    Number(b.shared) - Number(a.shared) || a.count - b.count);
}
