import { decodeFieldRef, formatTrayMetres } from 'viewer-core';

export function trayAxis(field) {
  if (field?.category !== 'CCP_TRAY_SYSTEM') return null;
  return ['Width', 'Length'].includes(field.property) ? field.property : null;
}

// Query-only copies keep raw IFC properties and stored DB snapshots intact.
export function projectTrayQuery(records, rows, resolve, mappings) {
  const axes = new Set(rows.map(row => trayAxis(row.field ||
    (row.fieldId ? decodeFieldRef(row.fieldId) : row))).filter(Boolean));
  if (!axes.size || !resolve) return records;
  return records.map(record => {
    const props = record.properties || {};
    // Skip unrelated geometry before inspecting its native IFC properties.
    const key = record.modelId + ':' + Number(record.localId);
    if (!props.CCP_TRAY_SYSTEM && !mappings?.has(key) &&
        !/CABLECARRIER/i.test(record.ifcClass || '')) return record;
    const bag = {...props.CCP_TRAY_SYSTEM};
    const result = resolve(record);
    const metres = result?.longitudM;
    if (axes.has('Length')) bag.Length = formatTrayMetres(metres);
    if (axes.has('Width')) bag.Width = result?.anchoMm ?? '';
    return {...record, trayLengthM: metres, properties:{...props, CCP_TRAY_SYSTEM:bag}};
  });
}

export function trayLengthSummary(records) {
  // Resolver precision is one nanometre. Sum integers to avoid drift at rounding boundaries.
  let total = 0n;
  let count = 0;
  for (const {trayLengthM} of records) {
    if (!Number.isFinite(trayLengthM)) continue;
    total += BigInt(Math.round(trayLengthM * 1e9));
    count++;
  }
  if (!count) return 'Total length: —';
  const coverage = count === records.length ? '' : ' (' + count + ' of ' + records.length + ')';
  return 'Total length: ' + formatTrayMetres(Number(total) / 1e9) + ' m' + coverage;
}
