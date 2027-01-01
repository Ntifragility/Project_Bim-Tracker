import { formatTrayMetres, resolveTrayElementDimensionsForOutput } from 'viewer-core';
import { registryDimensions } from 'supabase-io';
import { applyDimensionSourceMapping } from './dimension-source-store.js';

export const axes = ['width', 'length'];

export function dimensionSnapshot(record, mapping) {
  const out = resolveTrayElementDimensionsForOutput(record, mapping);
  const result = {};
  for (const axis of axes) {
    const r = out[axis];
    if (!r.chosenRef && r.status !== 'ok') continue;
    // Missing metadata must never turn an unresolved source into a fabricated zero.
    if (r.valueMm < 0) continue;
    result[axis] = {
      value: r.status === 'ok' ? (axis === 'width' ? out.anchoMm : out.longitudM) : null,
      mode: r.mode, source: r.chosenRef, sourceUnit: r.status === 'ok' ? r.sourceUnit : null,
      fallbackUnit: mapping?.[axis]?.fallbackUnit || null,
    };
  }
  return Object.keys(result).length ? registryDimensions(result) : undefined;
}

export function dimensionLabel(axis, d) {
  if (!d) return '';
  const ref = d.source;
  return [d.value == null ? 'Unresolved' : axis === 'width' ? d.value + ' mm' : formatTrayMetres(d.value) + ' m',
    d.mode === 'auto' ? 'Auto' : '', ref && [ref.psetName, ref.propertyName, ref.origin,
      ref.isQuantity ? 'quantity' : 'property', ref.occurrenceIndex + 1].join(' / '),
    d.sourceUnit, d.fallbackUnit && 'manual ' + d.fallbackUnit].filter(Boolean).join(' · ');
}

export function restoreDimensions(ctx, api, changes) {
  const mappings = ctx.dimensionSourceMappings ??= new Map();
  const models = new Set();
  const mismatches = new Set();
  for (const change of changes) {
    const {axis, saved, element} = change;
    const ref = saved.mode === 'auto' ? {mode:'auto'} : {...saved.source, fallbackUnit:saved.fallbackUnit};
    applyDimensionSourceMapping(mappings, [element], axis, ref);
    models.add(element.modelId);
    const live = api.resolveTrayElementDimensions?.(element);
    if (api.resolveTrayElementDimensions && (!live || (axis === 'width' ? live.anchoMm : live.longitudM) !== (saved.value ?? ''))) {
      mismatches.add(element.globalId);
    }
  }
  if (changes.length) {
    api.persistDimensionSourcesForModelIds?.(models);
    api.refreshSelectedPropertiesTag?.();
  }
  return mismatches;
}
