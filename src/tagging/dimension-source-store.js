// src/tagging/dimension-source-store.js
// Model- and element-scoped local persistence and pure mutation/validation helpers
// for Cable Tray Width & Length source mappings.
// Zero DOM / Three.js dependencies. Never touches Supabase or IFC export format.

import {
  AUTO_SOURCE_REF,
  isExcludedSourcePset,
  normalizeDimensionSourceRef,
  resolveTrayDimension,
} from 'viewer-core';
import { computeSessionKey, normalizeModelBaseName } from './session-cache.js';

export const DIMENSION_SOURCE_SCHEMA_VERSION = 1;
const STORAGE_KEY_PREFIX = 'covillaf-tray-dim-sources:v1:';

export function makeDimensionElementKey(modelId, localId) {
  return `${String(modelId ?? '').trim()}:${Number(localId)}`;
}

// Bind the unit to the actual source, including the source chosen by Auto.
// If a mixed selection contains unresolved rows, leave previous choices alone.
export function applyDimensionUnit(mappings, summary, unit) {
  const targets = summary.perElementResults.filter(({ resolved }) => resolved.canSetUnit);
  const rows = targets.length ? targets : summary.perElementResults.filter(({ resolved }) => resolved.fallbackUnit);
  for (const { record, resolved } of rows) {
    applyDimensionSourceMapping(mappings, [record], summary.dimension, {
      ...resolved.chosenRef, fallbackUnit: unit,
    });
  }
  return rows.length;
}

/**
 * Applies a chosen DimensionSourceRef to `dimension` ('width' | 'length') ONLY,
 * keeping the other dimension completely independent.
 * When `availableKeys` (Set or Array) is provided for an explicit property source,
 * applies ONLY to available elements and preserves previous mappings on skipped elements.
 *
 * @returns {{ appliedKeys: string[], skippedKeys: string[], changedCount: number }}
 */
export function applyDimensionSourceMapping(
  mappingsMap,
  targetElements = [],
  dimension = 'width',
  sourceRef = AUTO_SOURCE_REF,
  { availableKeys = null } = {},
) {
  if (!(mappingsMap instanceof Map)) {
    throw new TypeError('mappingsMap must be a Map');
  }
  const dim = dimension === 'length' ? 'length' : 'width';
  const normRef = normalizeDimensionSourceRef(sourceRef);
  const availSet =
    normRef.mode === 'property' && availableKeys !== null
      ? availableKeys instanceof Set
        ? availableKeys
        : new Set(availableKeys)
      : null;

  const appliedKeys = [];
  const skippedKeys = [];
  let changedCount = 0;

  for (const el of targetElements || []) {
    if (!el) continue;
    const modelId = String(el.modelId ?? '').trim();
    const localId = Number(el.localId);
    if (!modelId || !Number.isFinite(localId)) continue;
    const key = el.key || makeDimensionElementKey(modelId, localId);

    if (availSet && !availSet.has(key)) {
      skippedKeys.push(key);
      continue;
    }

    const prev = mappingsMap.get(key) || {
      modelId,
      localId,
      globalId: String(el.globalId || ''),
    };
    const next = {
      modelId,
      localId,
      globalId: String(el.globalId || prev.globalId || ''),
    };
    if (prev.width) next.width = prev.width;
    if (prev.length) next.length = prev.length;

    const prevDimStr = JSON.stringify(prev[dim] || AUTO_SOURCE_REF);
    const nextDimStr = JSON.stringify(normRef);

    if (normRef.mode === 'auto') {
      delete next[dim];
    } else {
      next[dim] = { ...normRef };
    }

    if (!next.width && !next.length) {
      mappingsMap.delete(key);
    } else {
      mappingsMap.set(key, next);
    }

    appliedKeys.push(key);
    if (prevDimStr !== nextDimStr) changedCount += 1;
  }

  return { appliedKeys, skippedKeys, changedCount };
}

/**
 * Serializes all explicit dimension source mappings for a single loaded model
 * into a schema-versioned payload scoped to `(sessionKey, element)`.
 */
export function serializeModelDimensionSources({
  modelId,
  modelName = '',
  byteLength = 0,
  mappingsMap = new Map(),
} = {}) {
  const sessionKey = computeSessionKey(modelName, byteLength);
  const baseName = normalizeModelBaseName(modelName);
  const entries = {};

  if (mappingsMap instanceof Map) {
    for (const entry of mappingsMap.values()) {
      if (!entry || entry.modelId !== modelId) continue;
      const width = entry.width ? normalizeDimensionSourceRef(entry.width) : null;
      const length = entry.length ? normalizeDimensionSourceRef(entry.length) : null;
      const hasWidth = width && width.mode === 'property' && !isExcludedSourcePset(width.psetName);
      const hasLength = length && length.mode === 'property' && !isExcludedSourcePset(length.psetName);
      if (!hasWidth && !hasLength) continue;

      const elemKey = entry.globalId ? `gid:${entry.globalId}` : `lid:${Number(entry.localId)}`;
      entries[elemKey] = {
        globalId: String(entry.globalId || ''),
        localId: Number(entry.localId),
        ...(hasWidth ? { width } : {}),
        ...(hasLength ? { length } : {}),
      };
    }
  }

  return {
    schemaVersion: DIMENSION_SOURCE_SCHEMA_VERSION,
    sessionKey,
    baseName,
    modelName: String(modelName || ''),
    byteLength: Number(byteLength) || 0,
    updatedAt: Date.now(),
    mappings: entries,
  };
}

/**
 * Reconciles and validates saved dimension source mappings onto a loaded model's
 * live records. Preserves explicit references even when missing so they are flagged
 * as missing (never silently reverted to Auto or substituted with zero).
 */
export function restoreAndValidateModelDimensionSources(
  savedPayload,
  {
    modelId,
    recordsByLocalId = new Map(),
    globalIdToLocalId = new Map(),
    projectLengthUnit = '',
  } = {},
) {
  const restoredEntries = [];
  const missingWidthKeys = [];
  const missingLengthKeys = [];
  let discardedCount = 0;

  if (
    !savedPayload ||
    typeof savedPayload !== 'object' ||
    savedPayload.schemaVersion !== DIMENSION_SOURCE_SCHEMA_VERSION ||
    !savedPayload.mappings ||
    typeof savedPayload.mappings !== 'object' ||
    !modelId
  ) {
    return {
      restoredEntries,
      missingWidthKeys,
      missingLengthKeys,
      discardedCount,
    };
  }

  for (const item of Object.values(savedPayload.mappings)) {
    if (!item || typeof item !== 'object') {
      discardedCount += 1;
      continue;
    }

    let resolvedLocalId = Number(item.localId);
    if (item.globalId && globalIdToLocalId instanceof Map && globalIdToLocalId.has(item.globalId)) {
      resolvedLocalId = Number(globalIdToLocalId.get(item.globalId));
    }
    if (!Number.isFinite(resolvedLocalId)) {
      discardedCount += 1;
      continue;
    }

    const liveRecord = recordsByLocalId instanceof Map ? recordsByLocalId.get(resolvedLocalId) : null;
    // If records are loaded and this element doesn't exist in the model at all, skip it
    if (recordsByLocalId instanceof Map && recordsByLocalId.size > 0 && !liveRecord) {
      discardedCount += 1;
      continue;
    }

    const width = item.width ? normalizeDimensionSourceRef(item.width) : null;
    const length = item.length ? normalizeDimensionSourceRef(item.length) : null;
    const hasWidth = width && width.mode === 'property' && !isExcludedSourcePset(width.psetName);
    const hasLength = length && length.mode === 'property' && !isExcludedSourcePset(length.psetName);
    if (!hasWidth && !hasLength) {
      discardedCount += 1;
      continue;
    }

    const key = makeDimensionElementKey(modelId, resolvedLocalId);
    const restored = {
      key,
      modelId,
      localId: resolvedLocalId,
      globalId: String(liveRecord?.globalId || item.globalId || ''),
      ...(hasWidth ? { width } : {}),
      ...(hasLength ? { length } : {}),
    };
    restoredEntries.push(restored);

    // Validate against live record if available (flag missing sources, do NOT drop or switch to Auto)
    if (liveRecord) {
      if (hasWidth) {
        const wRes = resolveTrayDimension(liveRecord, 'width', width, { projectLengthUnit });
        if (wRes.status === 'missing') missingWidthKeys.push(key);
      }
      if (hasLength) {
        const lRes = resolveTrayDimension(liveRecord, 'length', length, { projectLengthUnit });
        if (lRes.status === 'missing') missingLengthKeys.push(key);
      }
    }
  }

  return {
    restoredEntries,
    missingWidthKeys,
    missingLengthKeys,
    discardedCount,
  };
}

/**
 * Local storage persistence adapter scoped per model sessionKey.
 */
export function createDimensionSourceStorage({ storage = null } = {}) {
  const backend = storage ?? (typeof globalThis !== 'undefined' ? globalThis.localStorage : null);

  function keyFor(sessionKey) {
    return `${STORAGE_KEY_PREFIX}${sessionKey}`;
  }

  function saveModelMappings(payload) {
    if (!backend || !payload?.sessionKey) return false;
    try {
      const hasAny = payload.mappings && Object.keys(payload.mappings).length > 0;
      const k = keyFor(payload.sessionKey);
      if (!hasAny) {
        backend.removeItem(k);
      } else {
        backend.setItem(k, JSON.stringify(payload));
      }
      return true;
    } catch {
      return false;
    }
  }

  function loadModelMappings(modelName, byteLength = 0) {
    if (!backend || !modelName) return null;
    try {
      const exactKey = computeSessionKey(modelName, byteLength);
      const raw = backend.getItem(keyFor(exactKey));
      if (raw) return JSON.parse(raw);
      return null;
    } catch {
      return null;
    }
  }

  function clearModelMappings(modelName, byteLength = 0) {
    if (!backend || !modelName) return false;
    try {
      const exactKey = computeSessionKey(modelName, byteLength);
      backend.removeItem(keyFor(exactKey));
      return true;
    } catch {
      return false;
    }
  }

  return {
    saveModelMappings,
    loadModelMappings,
    clearModelMappings,
  };
}
