import { sourceFields } from './tray-source-fields.js';
import { parseStepGraph, splitTopLevelStepArgs } from './ifc-element-exporter.js';
import { createIfcGuid } from './ifc-tag-exporter.js';
import { references } from './safe/step-utils.js';

export async function collectTrayDimensions(ctx, api, selection = null) {
  if (!api.resolveTrayElementDimensions) return [];
  const selected = selection && new Map(Object.entries(selection).map(([id, ids]) => [id, new Set(Array.from(ids, Number))]));
  const items = new Map();
  for (const entry of ctx.loadedModels || []) {
    const modelId = entry.model?.modelId || entry.model?.uuid || entry.uuid;
    for (const localId of entry.ifcDimensionSources?.keys() || []) {
      if (!selected || selected.get(modelId)?.has(localId)) {
        items.set(JSON.stringify([modelId, localId]), {modelId, localId});
      }
    }
  }
  for (const row of [...(api.getAllAnnotatedElements?.() || []), ...(ctx.dimensionSourceMappings?.values() || [])]) {
    if (selected && !selected.get(row.modelId)?.has(Number(row.localId))) continue;
    items.set(JSON.stringify([row.modelId, Number(row.localId)]), row);
  }
  const rows = [];
  for (const row of items.values()) {
    let dimensions = api.resolveTrayElementDimensions(row);
    if (!dimensions) {
      try {
        dimensions = await api.readElementDimensions?.(row);
      } catch {
        dimensions = null;
      }
    }
    const mapping = ctx.dimensionSourceMappings?.get(row.modelId + ':' + Number(row.localId));
    rows.push({ modelId: row.modelId, localId: Number(row.localId), dimensions,
      ...(mapping?.width || mapping?.length ? { mapping } : {}) });
  }
  return rows;
}

// Run after tag writes so newly created and existing sets follow the same path.
export function writeTrayDimensions(bytes, rows) {
  if (!rows.length) return { bytes, applied: 0, skipped: 0 };
  const graph = parseStepGraph(bytes);
  const { entities, definedByProps } = graph;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const args = e => splitTopLevelStepArgs(decoder.decode(graph.bytes.subarray(e.argsStart, e.argsEnd))).map(s => s.trim());
  const uses = new Map();
  const units = {};
  let next = 1, end = 0, applied = 0, skipped = 0;
  for (const e of entities.values()) {
    next = Math.max(next, e.id + 1);
    end = Math.max(end, e.end);
    for (const id of e.refs) uses.set(id, (uses.get(id) || 0) + 1);
    if (e.type === 'IFCSIUNIT') {
      const spec = args(e).join(',').toUpperCase();
      if (spec === '*,.LENGTHUNIT.,.MILLI.,.METRE.') units.Width = e.id;
      if (spec === '*,.LENGTHUNIT.,$,.METRE.') units.Length = e.id;
    }
  }
  const edits = new Map(), added = [];
  function add(type, fields) {
    const id = next++;
    added.push('#' + id + '=' + type + '(' + fields.join(',') + ');');
    return id;
  }
  const guid = () => "'" + createIfcGuid() + "'";
  const list = ids => '(' + ids.map(id => '#' + id).join(',') + ')';
  const pendingTargets = new Map();
  for (const { localId, dimensions, mapping } of rows) {
    const el = entities.get(localId);
    if (!el || (!mapping && !dimensions?.width && !dimensions?.length)) { skipped++; continue; }
    const changes = new Map();
    for (const name of ['Width', 'Length']) {
      const d = dimensions?.[name.toLowerCase()];
      for (const [key, value] of sourceFields(name, d, mapping?.[name.toLowerCase()])) {
        changes.set(key, value);
      }
      if (d?.status === 'ok' && Number.isFinite(d.valueMm)) {
        const value = name === 'Length' ? (d.valueM ?? d.valueMm / 1000) : (dimensions.anchoMm ?? d.valueMm);
        changes.set(name, value);
      }
      else if (d?.status === 'missing' || d?.status === 'unknown-unit') {
        changes.set(name, null);
        skipped++;
      }
    }
    if (!changes.size) continue;
    const sets = [];
    for (const rid of definedByProps.get(localId) || []) {
      const rel = entities.get(rid), fields = args(rel);
      const set = entities.get(Number(fields[5].slice(1)));
      if (set?.type === 'IFCPROPERTYSET' && args(set)[2].toUpperCase() === "'CCP_TRAY_SYSTEM'") {
        sets.push({ rel, set, fields });
      }
    }
    if (sets.length > 1) { skipped++; continue; }
    const { rel, set, fields } = sets[0] || {};
    const owner = args(el)[1] || '$';
    const p = set ? args(set) : [guid(), owner, "'CCP_TRAY_SYSTEM'", '$'];
    const ids = set ? references(p[4]) : [];
    const targets = rel && (pendingTargets.get(rel) || references(fields[4]));
    const shared = set && (uses.get(set.id) > 1 || targets.length > 1);
    const keep = [];
    let changed = false;
    for (const id of ids) {
      const prop = entities.get(id);
      const a = prop?.type === 'IFCPROPERTYSINGLEVALUE' && args(prop);
      const name = a && [...changes.keys()].find(n => a[0].toLowerCase() === "'" + n.toLowerCase() + "'");
      if (!name) { keep.push(id); continue; }
      const value = changes.get(name);
      if (typeof value === 'string' && a[2] === "IFCTEXT('" + value + "')") {
        keep.push(id);
        changes.delete(name);
        continue;
      }
      if (value !== null && units[name] && a[3] === '#' + units[name] && a[2].toUpperCase() === 'IFCLENGTHMEASURE(' + real(value) + ')') {
        keep.push(id);
        changes.delete(name);
        continue;
      }
      changed = true;
      if (!shared && uses.get(id) === 1) edits.set(prop, '');
    }
    for (const [name, value] of changes) {
      if (value === null) continue;
      if (typeof value === 'string') {
        keep.push(add('IFCPROPERTYSINGLEVALUE', ["'" + name + "'", '$', "IFCTEXT('" + value + "')", '$']));
        changed = true;
        continue;
      }
      units[name] ??= add('IFCSIUNIT', ['*', '.LENGTHUNIT.', name === 'Width' ? '.MILLI.' : '$', '.METRE.']);
      keep.push(add('IFCPROPERTYSINGLEVALUE', ["'" + name + "'", '$', 'IFCLENGTHMEASURE(' + real(value) + ')', '#' + units[name]]));
      changed = true;
    }
    if (!changed) continue;
    p[4] = list(keep);
    if (set && !shared) {
      edits.set(set, keep.length ? p.join(',') : '');
      if (!keep.length) edits.set(rel, '');
    } else {
      if (rel) {
        const remaining = targets.filter(id => id !== localId);
        pendingTargets.set(rel, remaining);
        fields[4] = list(remaining);
        edits.set(rel, remaining.length ? fields.join(',') : '');
      }
      if (keep.length) {
        p[0] = guid();
        const pid = add('IFCPROPERTYSET', p);
        add('IFCRELDEFINESBYPROPERTIES', [guid(), owner, '$', '$', list([localId]), '#' + pid]);
      }
    }
    applied++;
  }
  if (!applied) return { bytes, applied, skipped };
  const chunks = [];
  let cursor = 0;
  for (const [e, replacement] of [...edits].sort(([a], [b]) => a.start - b.start)) {
    chunks.push(graph.bytes.subarray(cursor, replacement ? e.argsStart : e.start), encoder.encode(replacement));
    cursor = replacement ? e.argsEnd : e.end;
  }
  chunks.push(graph.bytes.subarray(cursor, end), encoder.encode('\n' + added.join('\n') + '\n'), graph.bytes.subarray(end));
  const output = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) { output.set(c, offset); offset += c.length; }
  return { bytes: output, applied, skipped };
}

function real(value) {
  return Number.isInteger(value) && Math.abs(value) < 1e21 ? value + '.' : String(value).replace('e', 'E');
}
