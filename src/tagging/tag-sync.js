import { axes, dimensionLabel } from './dimension-sync.js';
import { registryDimensions } from 'supabase-io';
// src/tagging/tag-sync.js
// Pure AVEVA-style ("Compare & Update") engineering tag registry reconciler.
// Zero DOM, zero browser storage, zero Three.js, zero network calls (docs/specs/tray/supabase-tag-sync.md R2).

import { deriveEscAccFromUniqueTag } from './material-dictionary.js';

const SYNC_FIELDS = ['subTipo', 'tension', 'escAcc'];

export const IFC_GLOBAL_ID_REGEX = /^[0-3][0-9A-Za-z_$]{21}$/;

const EXCLUDED_METADATA_CLASSES = new Set([
  'IFCPROPERTYSET',
  'IFCELEMENTQUANTITY',
  'IFCRELDEFINESBYPROPERTIES',
  'IFCRELDEFINESBYTYPE',
  'IFCRELCONTAINEDINSPATIALSTRUCTURE',
  'IFCRELAGGREGATES',
  'IFCRELASSOCIATESMATERIAL',
  'IFCRELASSIGNSTOGROUP',
  'IFCOWNERHISTORY',
  'IFCPROJECT',
  'IFCSITE',
  'IFCBUILDING',
  'IFCBUILDINGSTOREY',
  'IFCSPACE',
  'IFCMATERIAL',
  'IFCMATERIALLAYERSET',
  'IFCPROPERTYSINGLEVALUE',
  'IFCQUANTITYLENGTH',
  'IFCQUANTITYAREA',
  'IFCQUANTITYVOLUME',
  'IFCQUANTITYCOUNT',
  'IFCQUANTITYWEIGHT',
]);

/**
 * Validates an exact case-sensitive 22-character IFC GlobalId.
 * @param {string} globalId
 * @returns {boolean}
 */
export function isValidIfcGlobalId(globalId = '') {
  return typeof globalId === 'string' && IFC_GLOBAL_ID_REGEX.test(globalId);
}

/**
 * Returns true if an IFC class is non-element metadata or spatial container
 * that must be excluded from tray registry synchronization.
 */
export function isExcludedMetadataClass(ifcClass = '') {
  const upper = String(ifcClass ?? '').trim().toUpperCase();
  if (!upper) return false;
  if (EXCLUDED_METADATA_CLASSES.has(upper)) return true;
  if (upper.startsWith('IFCREL') || upper.endsWith('TYPE')) return true;
  return false;
}

const POSITIVE_TRAY_CLASSES = new Set([
  'IFCCABLECARRIERSEGMENT',
  'IFCCABLECARRIERFITTING',
  'IFCCABLEFITTING',
]);

// Only a read may probe a generic part. Membership must be independently
// proven by a row for this source and exact GlobalId before reconciliation.
export function canProbeRegistryPart(el) {
  return String(el.ifcClass).trim().toUpperCase() === 'IFCBUILDINGELEMENTPART'
    && isValidIfcGlobalId(el.globalId);
}

function resolvePullScope(candidates, rows, sourceModelId) {
  const registered = new Set(rows.filter(row => row && sourceModelId &&
    (row.sourceModelId ?? row.source_model_id) === sourceModelId
  ).map(row => row.ifcGlobalId ?? row.ifc_global_id));
  return candidates.filter(Boolean).flatMap(el => {
    if (isEligibleTrayElement(el)) return [el];
    if (!canProbeRegistryPart(el) || !registered.has(el.globalId)) return [];
    return [{ ...el, registryMembershipConfirmed: true }];
  });
}

const TRAY_PART_MARKER_RE = /cable\s*tray|bandeja|ladder|escalerilla|\btray\b/i;

/**
 * Positive eligibility check for cable tray segments and fittings (including
 * verified P22114 IfcBuildingElementPart tray parts).
 * Rejects IfcWall, IfcSlab, metadata, and unrelated IfcBuildingElementPart items.
 */
export function isEligibleTrayElement(el = null) {
  if (!el || typeof el !== 'object') return false;
  const ifcClass = String(el.ifcClass || el.ifcClassUpper || el.type || '').trim().toUpperCase();
  if (!ifcClass || isExcludedMetadataClass(ifcClass)) return false;
  if (POSITIVE_TRAY_CLASSES.has(ifcClass)) return true;

  if (ifcClass === 'IFCBUILDINGELEMENTPART') {
    if (el.hasTraySystemPset === true) return true;
    if (String(el.elementTag ?? '').trim().length > 0) return true;
    const text = [el.name, el.family, el.category, el.objectType, el.typeName]
      .filter(Boolean)
      .join(' ');
    return TRAY_PART_MARKER_RE.test(text);
  }
  return false;
}

/**
 * Enumerates eligible tray elements and fittings (including untagged elements
 * with no CCP_TRAY_SYSTEM property set) using positive eligibility, rejects
 * mixed-model batches when `boundModelId` is provided, and rejects missing,
 * malformed, or duplicate GlobalIds within the bound source model.
 */
export function validateSyncSourceElements(elements = [], { sourceModelId = '', boundModelId = '', allowRegisteredParts = false } = {}) {
  const safeElements = Array.isArray(elements) ? elements : [];
  const boundId = String(boundModelId ?? '').trim();
  const eligibleElements = [];
  const errors = [];
  const seenGlobalIds = new Map(); // exact case-sensitive globalId -> first element
  let excludedMetadataCount = 0;

  for (const el of safeElements) {
    if (!el) continue;
    const modelId = String(el.modelId ?? '');
    const localId = Number(el.localId ?? 0);

    if (boundId && modelId !== boundId) {
      errors.push({
        modelId,
        localId,
        globalId: String(el.globalId ?? ''),
        reason: 'mixed-model-batch',
        message: `Element ${modelId}:${localId} does not belong to bound model "${boundId}".`,
      });
      continue;
    }

    if (!isEligibleTrayElement(el) && !(allowRegisteredParts && el.registryMembershipConfirmed && canProbeRegistryPart(el))) {
      excludedMetadataCount += 1;
      continue;
    }

    const gid = typeof el.globalId === 'string' ? el.globalId : String(el.globalId ?? '');

    if (!gid) {
      errors.push({
        modelId,
        localId,
        globalId: '',
        reason: 'missing-global-id',
        message: `Element ${modelId}:${localId} is missing an IFC GlobalId.`,
      });
      continue;
    }

    if (!isValidIfcGlobalId(gid)) {
      errors.push({
        modelId,
        localId,
        globalId: gid,
        reason: 'malformed-global-id',
        message: `Element ${modelId}:${localId} has malformed IFC GlobalId "${gid}".`,
      });
      continue;
    }

    if (seenGlobalIds.has(gid)) {
      const first = seenGlobalIds.get(gid);
      errors.push({
        modelId,
        localId,
        globalId: gid,
        reason: 'duplicate-global-id',
        duplicateOf: { modelId: first.modelId, localId: first.localId },
        message: `Duplicate IFC GlobalId "${gid}" in source ${sourceModelId || modelId}: #${first.localId} and #${localId}.`,
      });
      continue;
    }

    seenGlobalIds.set(gid, { modelId, localId });
    eligibleElements.push(el);
  }

  return {
    ok: errors.length === 0,
    sourceModelId: String(sourceModelId || ''),
    boundModelId: boundId,
    eligibleElements,
    errors,
    excludedMetadataCount,
  };
}

/**
 * Extracts GlobalId-keyed outbound upsert rows for a logical source model.
 * - Includes untagged elements with `uniqueTag: null`.
 * - Rejects mixed-model batches, missing/malformed/duplicate GlobalIds, and normalized duplicate non-blank UNIQUE TAGs.
 * - Marks unseen rows as `insertOnly: true` and seen rows with `expectedUpdatedAt` for version-checked updates.
 */
export function extractGlobalIdUpsertRows(
  elements = [],
  {
    sourceModelId = '',
    boundModelId = '',
    deriveEscAccWhenBlank = true,
    expectedUpdatedAtByGlobalId = null,
  } = {},
) {
  const srcId = String(sourceModelId ?? '').trim();
  if (!srcId) {
    return {
      ok: false,
      rows: [],
      errors: [{ reason: 'missing-source-model-id', message: 'A confirmed source_model_id is required.' }],
    };
  }

  const validation = validateSyncSourceElements(elements, { sourceModelId: srcId, boundModelId });
  if (!validation.ok) {
    return { ok: false, rows: [], errors: validation.errors, excludedMetadataCount: validation.excludedMetadataCount };
  }

  const rows = [];
  const errors = [];
  const seenNormalizedTags = new Map(); // normTag -> { modelId, localId, globalId, uniqueTag }

  for (const el of validation.eligibleElements) {
    const rawTag = String(el?.elementTag ?? '').trim();
    const uniqueTag = rawTag.length > 0 ? rawTag : null;
    if (uniqueTag !== null) {
      const norm = normalizeUniqueTagKey(uniqueTag);
      if (seenNormalizedTags.has(norm)) {
        const first = seenNormalizedTags.get(norm);
        errors.push({
          modelId: String(el.modelId ?? ''),
          localId: Number(el.localId ?? 0),
          globalId: el.globalId,
          uniqueTag,
          reason: 'duplicate-unique-tag',
          duplicateOf: first,
          message: `Duplicate UNIQUE TAG "${uniqueTag}" (conflicts with "${first.uniqueTag}" on #${first.localId}).`,
        });
        continue;
      }
      seenNormalizedTags.set(norm, {
        modelId: String(el.modelId ?? ''),
        localId: Number(el.localId ?? 0),
        globalId: el.globalId,
        uniqueTag,
      });
    }

    const subTipo = String(el?.subTipo ?? '').trim();
    const tension = String(el?.tension ?? '').trim();
    let escAcc = String(el?.escAcc ?? '').trim();
    if (!escAcc && uniqueTag && deriveEscAccWhenBlank) {
      escAcc = deriveEscAccFromUniqueTag(uniqueTag);
    }

    const expectedUpdatedAt =
      expectedUpdatedAtByGlobalId instanceof Map
        ? (expectedUpdatedAtByGlobalId.get(el.globalId) ?? null)
        : null;

    rows.push({
      sourceModelId: srcId,
      ifcGlobalId: el.globalId,
      uniqueTag,
      subTipo,
      tension,
      escAcc,
      ...(el.dimensions && {dimensions:el.dimensions}),
      ...(expectedUpdatedAt ? { expectedUpdatedAt } : { insertOnly: true }),
    });
  }

  if (errors.length > 0) {
    return { ok: false, rows: [], errors, excludedMetadataCount: validation.excludedMetadataCount };
  }

  rows.sort((a, b) => a.ifcGlobalId.localeCompare(b.ifcGlobalId));
  return { ok: true, rows, errors: [], excludedMetadataCount: validation.excludedMetadataCount };
}

/**
 * Reconciles loaded elements against GlobalId-keyed Supabase registry rows for a
 * specific logical source model.
 * - Matches strictly by (sourceModelId, ifcGlobalId) with exact case sensitivity.
 * - Pulls engineering fields (subTipo, tension, escAcc) onto both tagged and untagged trays.
 * - Separates UNIQUE TAG changes (assign, replace, clear) into `tagChanges` for explicit confirmation.
 */
export function computeGlobalIdSyncPlan(
  elements = [],
  registryRows = [],
  {
    sourceModelId = '',
    conflictMode = 'prefer-remote',
    deriveEscAccWhenBlank = true,
  } = {},
) {
  const srcId = String(sourceModelId ?? '').trim();
  const mode = conflictMode === 'fill-empty' ? 'fill-empty' : 'prefer-remote';
  const scope = resolvePullScope(Array.isArray(elements) ? elements : [], Array.isArray(registryRows) ? registryRows : [], srcId);
  const validation = validateSyncSourceElements(scope, { sourceModelId: srcId, allowRegisteredParts: true });

  const remoteByGlobalId = new Map();
  for (const row of Array.isArray(registryRows) ? registryRows : []) {
    const rowSrc = String(row?.sourceModelId ?? row?.source_model_id ?? '').trim();
    const rowGid = String(row?.ifcGlobalId ?? row?.ifc_global_id ?? '');
    if (!rowGid || (srcId && rowSrc && rowSrc !== srcId)) continue;
    const rawRemoteTag = row?.uniqueTag !== undefined ? row.uniqueTag : row?.unique_tag;
    const cleanRemoteTag = rawRemoteTag === null || rawRemoteTag === undefined
      ? null
      : (String(rawRemoteTag).trim() || null);
    remoteByGlobalId.set(rowGid, {
      id: String(row?.id ?? ''),
      sourceModelId: rowSrc || srcId,
      ifcGlobalId: rowGid,
      uniqueTag: cleanRemoteTag,
      dimensions: registryDimensions(row.dimensions),
      subTipo: String(row?.subTipo ?? row?.sub_tipo ?? '').trim(),
      tension: String(row?.tension ?? '').trim(),
      escAcc: String(row?.escAcc ?? row?.esc_acc ?? '').trim(),
      updatedAt: String(row?.updatedAt ?? row?.updated_at ?? ''),
    });
  }

  const updates = [];
  const dimensionUpdates = [];
  const tagChanges = [];
  const unmatchedGlobalIds = [];
  let matchedElements = 0;
  let unchangedElements = 0;
  const skippedIds = [];

  for (const el of validation.eligibleElements) {
    const gid = el.globalId;
    const remote = remoteByGlobalId.get(gid);
    if (!remote) {
      unmatchedGlobalIds.push(gid);
      continue;
    }

    matchedElements += 1;
    const modelId = String(el.modelId ?? '');
    const localId = Number(el.localId ?? 0);
    const key = String(el.key ?? `${modelId}:${localId}`);
    const localTag = String(el?.elementTag ?? '').trim();
    const remoteTag = remote.uniqueTag || '';

    if (localTag !== remoteTag) {
      const kind = !localTag && remoteTag ? 'assign' : (localTag && !remoteTag ? 'clear' : 'replace');
      tagChanges.push({
        modelId,
        localId,
        key,
        ifcGlobalId: gid,
        registryId: remote.id,
        kind,
        beforeTag: localTag,
        afterTag: remoteTag,
        updatedAt: remote.updatedAt,
      });
    }

    const before = {
      subTipo: String(el?.subTipo ?? '').trim(),
      tension: String(el?.tension ?? '').trim(),
      escAcc: String(el?.escAcc ?? '').trim(),
    };
    const after = { ...before };
    let hadConflict = false;

    for (const field of SYNC_FIELDS) {
      let candidate = remote[field];
      if (field === 'escAcc' && !candidate && !before.escAcc && localTag && deriveEscAccWhenBlank) {
        candidate = deriveEscAccFromUniqueTag(localTag);
      }
      if (!candidate) {
        after[field] = before[field];
        continue;
      }
      if (mode === 'fill-empty') {
        if (!before[field]) {
          after[field] = candidate;
        } else {
          after[field] = before[field];
          if (remote[field] && before[field] !== remote[field]) hadConflict = true;
        }
      } else {
        after[field] = candidate;
      }
    }

    const previousCount = dimensionUpdates.length;
    for (const axis of axes) {
      const saved = remote.dimensions?.[axis];
      const current = el.dimensions?.[axis];
      if (!saved || JSON.stringify(current) === JSON.stringify(saved)) continue;
      if (mode === 'fill-empty' && (current?.mode === 'property' || current?.value != null)) {
        hadConflict = true;
      } else {
        dimensionUpdates.push({element:el, axis, saved, ifcGlobalId:gid});
      }
    }
    if (hadConflict) skippedIds.push(gid);

    const changedFields = SYNC_FIELDS.filter((f) => after[f] !== before[f]);
    if (changedFields.length === 0) {
      if (previousCount === dimensionUpdates.length) unchangedElements += 1;
      continue;
    }

    updates.push({
      modelId,
      localId,
      key,
      ifcGlobalId: gid,
      registryId: remote.id,
      uniqueTag: localTag,
      before,
      after,
      changedFields,
      updatedAt: remote.updatedAt,
    });
  }

  return {
    ok: validation.ok,
    errors: validation.errors,
    updates,
    tagChanges,
    dimensionUpdates,
    summary: {
      elementsScanned: validation.eligibleElements.length,
      excludedMetadataCount: validation.excludedMetadataCount,
      matchedElements,
      updatedElements: new Set([...updates, ...dimensionUpdates].map(row => row.ifcGlobalId)).size,
      tagChangeCount: tagChanges.length,
      unchangedElements,
      skippedConflicts: skippedIds.length,
      skippedIds,
      unmatchedGlobalIds,
    },
  };
}

/**
 * Normalizes a UNIQUE TAG for case-insensitive, whitespace-tolerant matching.
 * @param {string} uniqueTag
 * @returns {string}
 */
export function normalizeUniqueTagKey(uniqueTag = '') {
  return String(uniqueTag ?? '').trim().toUpperCase();
}

function readElementUniqueTag(element) {
  return String(element?.elementTag ?? '').trim();
}

/**
 * Indexes annotated model elements by normalized UNIQUE TAG so a single registry row
 * fans out cleanly to all 1..N 3D elements sharing that UNIQUE TAG.
 *
 * @param {Array<object>} elements
 * @returns {Map<string, Array<object>>}
 */
export function buildUniqueTagIndex(elements = []) {
  const index = new Map();
  if (!Array.isArray(elements)) return index;

  for (const el of elements) {
    const tag = readElementUniqueTag(el);
    const norm = normalizeUniqueTagKey(tag);
    if (!norm) continue;
    let bucket = index.get(norm);
    if (!bucket) {
      bucket = [];
      index.set(norm, bucket);
    }
    bucket.push(el);
  }
  return index;
}

function buildRegistryLookup(registryRows = []) {
  const lookup = new Map();
  if (!Array.isArray(registryRows)) return lookup;

  for (const row of registryRows) {
    const rawTag = String(row?.uniqueTag ?? row?.unique_tag ?? '').trim();
    const norm = normalizeUniqueTagKey(rawTag);
    if (!norm) continue;

    const incoming = {
      uniqueTag: rawTag,
      subTipo: String(row?.subTipo ?? row?.sub_tipo ?? '').trim(),
      tension: String(row?.tension ?? '').trim(),
      escAcc: String(row?.escAcc ?? row?.esc_acc ?? '').trim(),
    };

    const existing = lookup.get(norm);
    if (!existing) {
      lookup.set(norm, incoming);
    } else {
      if (incoming.subTipo) existing.subTipo = incoming.subTipo;
      if (incoming.tension) existing.tension = incoming.tension;
      if (incoming.escAcc) existing.escAcc = incoming.escAcc;
    }
  }
  return lookup;
}

/**
 * Computes a deterministic synchronization plan reconciling loaded model elements
 * against Supabase tag registry rows.
 *
 * @param {Array<object>} elements
 * @param {Array<object>} registryRows
 * @param {object} [options]
 * @param {'prefer-remote' | 'fill-empty'} [options.conflictMode='prefer-remote']
 * @param {boolean} [options.deriveEscAccWhenBlank=true]
 */
export function computeSyncPlan(
  elements = [],
  registryRows = [],
  { conflictMode = 'prefer-remote', deriveEscAccWhenBlank = true } = {},
) {
  const safeElements = Array.isArray(elements) ? elements : [];
  const mode = conflictMode === 'fill-empty' ? 'fill-empty' : 'prefer-remote';
  const registryLookup = buildRegistryLookup(registryRows);

  const updates = [];
  const distinctTags = new Map();
  const unmatchedTagMap = new Map();

  let elementsScanned = 0;
  let untaggedElements = 0;
  let matchedElements = 0;
  let updatedElements = 0;
  let unchangedElements = 0;
  let skippedConflicts = 0;

  for (const el of safeElements) {
    elementsScanned += 1;
    const uniqueTag = readElementUniqueTag(el);
    const normTag = normalizeUniqueTagKey(uniqueTag);
    if (!normTag) {
      untaggedElements += 1;
      continue;
    }

    if (!distinctTags.has(normTag)) {
      distinctTags.set(normTag, uniqueTag);
    }

    const remote = registryLookup.get(normTag);
    if (!remote) {
      if (!unmatchedTagMap.has(normTag)) {
        unmatchedTagMap.set(normTag, distinctTags.get(normTag));
      }
      continue;
    }

    matchedElements += 1;

    const before = {
      subTipo: String(el?.subTipo ?? '').trim(),
      tension: String(el?.tension ?? '').trim(),
      escAcc: String(el?.escAcc ?? '').trim(),
    };

    const after = { ...before };
    let elementHadConflict = false;

    for (const field of SYNC_FIELDS) {
      let candidate = remote[field];
      if (field === 'escAcc' && !candidate && !before.escAcc && deriveEscAccWhenBlank) {
        candidate = deriveEscAccFromUniqueTag(uniqueTag);
      }

      if (!candidate) {
        after[field] = before[field];
        continue;
      }

      if (mode === 'fill-empty') {
        if (!before[field]) {
          after[field] = candidate;
        } else {
          after[field] = before[field];
          if (remote[field] && before[field] !== remote[field]) {
            elementHadConflict = true;
          }
        }
      } else {
        after[field] = candidate;
      }
    }

    if (elementHadConflict) {
      skippedConflicts += 1;
    }

    const changedFields = SYNC_FIELDS.filter((f) => after[f] !== before[f]);
    if (changedFields.length === 0) {
      unchangedElements += 1;
      continue;
    }

    updatedElements += 1;
    const modelId = String(el?.modelId ?? '');
    const localId = Number(el?.localId ?? 0);
    const key = String(el?.key ?? `${modelId}:${localId}`);

    updates.push({
      modelId,
      localId,
      key,
      uniqueTag,
      before,
      after,
      changedFields,
    });
  }

  const unmatchedTags = Array.from(unmatchedTagMap.values()).sort((a, b) =>
    a.localeCompare(b),
  );

  return {
    updates,
    summary: {
      elementsScanned,
      untaggedElements,
      distinctTagsInModel: distinctTags.size,
      matchedElements,
      updatedElements,
      unchangedElements,
      skippedConflicts,
      unmatchedTags,
    },
  };
}

/**
 * Deduplicates tagged 3D elements sharing the same UNIQUE TAG into clean outbound
 * Supabase registry upsert rows (combining non-empty attributes across peer elements).
 *
 * @param {Array<object>} elements
 * @param {object} [options]
 * @param {boolean} [options.deriveEscAccWhenBlank=true]
 * @returns {Array<{ uniqueTag: string, subTipo: string, tension: string, escAcc: string }>}
 */
export function extractRegistryUpsertRows(
  elements = [],
  { deriveEscAccWhenBlank = true } = {},
) {
  const safeElements = Array.isArray(elements) ? elements : [];
  const byTag = new Map();

  for (const el of safeElements) {
    const rawTag = readElementUniqueTag(el);
    const normTag = normalizeUniqueTagKey(rawTag);
    if (!normTag) continue;

    let entry = byTag.get(normTag);
    if (!entry) {
      entry = {
        uniqueTag: rawTag,
        subTipo: '',
        tension: '',
        escAcc: '',
      };
      byTag.set(normTag, entry);
    }

    const subTipo = String(el?.subTipo ?? '').trim();
    const tension = String(el?.tension ?? '').trim();
    const escAcc = String(el?.escAcc ?? '').trim();

    if (!entry.subTipo && subTipo) entry.subTipo = subTipo;
    if (!entry.tension && tension) entry.tension = tension;
    if (!entry.escAcc && escAcc) entry.escAcc = escAcc;
  }

  const rows = [];
  for (const entry of byTag.values()) {
    if (!entry.escAcc && deriveEscAccWhenBlank) {
      entry.escAcc = deriveEscAccFromUniqueTag(entry.uniqueTag);
    }
    rows.push(entry);
  }

  rows.sort((a, b) => a.uniqueTag.localeCompare(b.uniqueTag));
  return rows;
}

/**
 * Computes normalized-missing UNIQUE TAGs that were previously observed in the session
 * and now have zero remaining loaded elements referencing them.
 *
 * @param {Map<string, string>} knownTagsMap Map of normalized tag key -> raw uniqueTag
 * @param {Array<object>} currentElements
 * @returns {string[]}
 */
export function computePendingDeletedTags(knownTagsMap, currentElements = []) {
  if (!(knownTagsMap instanceof Map) || knownTagsMap.size === 0) return [];
  const activeKeys = new Set();
  if (Array.isArray(currentElements)) {
    for (const el of currentElements) {
      const key = normalizeUniqueTagKey(readElementUniqueTag(el));
      if (key) activeKeys.add(key);
    }
  }
  const deleted = [];
  for (const [normKey, rawTag] of knownTagsMap.entries()) {
    if (!activeKeys.has(normKey) && rawTag) {
      deleted.push(rawTag);
    }
  }
  deleted.sort((a, b) => a.localeCompare(b));
  return deleted;
}

const ISO_UPDATED_AT_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;

function serializeNullableUniqueTag(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function serializeRegistryText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function computeFieldDiffs(localRow, remoteRow) {
  const specs = [
    { field: 'CCP_Tag_Unico', local: localRow.uniqueTag ?? '', remote: remoteRow.uniqueTag ?? '' },
    { field: 'SubTipo', local: localRow.subTipo ?? '', remote: remoteRow.subTipo ?? '' },
    { field: 'Tension', local: localRow.tension ?? '', remote: remoteRow.tension ?? '' },
    { field: 'EscAcc', local: localRow.escAcc ?? '', remote: remoteRow.escAcc ?? '' },
  ];
  for (const axis of axes) {
    if (!localRow.dimensions?.[axis]) continue;
    specs.push({field: axis === 'width' ? 'Width' : 'Length',
      local:dimensionLabel(axis, localRow.dimensions[axis]), remote:dimensionLabel(axis, remoteRow.dimensions?.[axis])});
  }
  const diffs = [];
  for (const s of specs) {
    if (s.local !== s.remote) {
      diffs.push({
        field: s.field,
        localValue: s.local,
        remoteValue: s.remote,
        isClear: s.remote !== '' && s.local === '',
      });
    }
  }
  return diffs;
}

/**
 * Deterministic fingerprint of a frozen eligible element list for drift detection
 * between preview read, user confirmation, and each write chunk.
 */
export function computeEligibleSnapshotFingerprint(elements = []) {
  const safe = Array.isArray(elements) ? elements : [];
  return safe
    .map((el) => {
      const tag = el?.delete === true ? '' : serializeRegistryText(el?.elementTag ?? '');
      return [
        String(el?.modelId ?? ''),
        String(Number(el?.localId)),
        String(el?.globalId ?? ''),
        tag,
        serializeRegistryText(el?.subTipo),
        serializeRegistryText(el?.tension),
        serializeRegistryText(el?.escAcc),
        JSON.stringify(el.dimensions),
      ].join('|');
    })
    .sort()
    .join('\n');
}

/**
 * Pure planner for Independent To DB push.
 * Compares frozen eligible IFC elements against remote registry rows by
 * (sourceModelId + case-sensitive ifcGlobalId) using exact registry serialization
 * (preserves "0", intentional blanks, explicit tag clear -> SQL NULL, NO auto-derivation).
 *
 * Decision table:
 *   - Missing remotely, never seen          -> new (insertOnly: true)
 *   - Missing remotely, previously seen     -> conflict ('remote-deleted', never recreate automatically)
 *   - Same values                           -> unchanged (skip; eligible to record verified identical version)
 *   - Different, known version still current-> changed (use known expectedUpdatedAt)
 *   - Different, no baseline                -> needsApproval (after explicit review, use exact preview timestamp)
 *   - Different, known version stale        -> conflict ('stale-version', blocked)
 */
export function planIndependentToDbPush(
  eligibleElements = [],
  remoteRows = [],
  {
    sourceModelId = '',
    boundModelId = '',
    knownVersionsByGlobalId = null,
  } = {},
) {
  const srcId = String(sourceModelId ?? '').trim();
  const validation = validateSyncSourceElements(eligibleElements, {
    sourceModelId: srcId,
    boundModelId,
  });
  const errors = [...validation.errors];

  // Validate unique normalized nonblank tags across the frozen eligible set
  const seenTags = new Map();
  const localByGlobalId = new Map();

  for (const el of validation.eligibleElements) {
    const uniqueTag = el?.delete === true ? null : serializeNullableUniqueTag(el?.elementTag);
    if (uniqueTag !== null) {
      const norm = normalizeUniqueTagKey(uniqueTag);
      if (seenTags.has(norm)) {
        const first = seenTags.get(norm);
        errors.push({
          modelId: el.modelId,
          localId: el.localId,
          globalId: el.globalId,
          reason: 'duplicate-unique-tag',
          message: `Duplicate UNIQUE TAG "${uniqueTag}" on #${first.localId} and #${el.localId}.`,
        });
      } else {
        seenTags.set(norm, el);
      }
    }

    localByGlobalId.set(el.globalId, {
      modelId: el.modelId,
      localId: Number(el.localId),
      ifcGlobalId: el.globalId,
      uniqueTag,
      subTipo: serializeRegistryText(el.subTipo),
      tension: serializeRegistryText(el.tension),
      escAcc: serializeRegistryText(el.escAcc),
      dimensions: registryDimensions(el.dimensions),
    });
  }

  // Validate remote preview rows: exact source match, no duplicate GlobalIds, valid updatedAt on every existing row
  const remoteByGlobalId = new Map();
  for (const r of Array.isArray(remoteRows) ? remoteRows : []) {
    if (!r || typeof r !== 'object') continue;
    const rSrc = String(r.sourceModelId ?? r.source_model_id ?? '').trim();
    const rGid = String(r.ifcGlobalId ?? r.ifc_global_id ?? '').trim();
    if (!rGid) continue;
    if (srcId && rSrc && rSrc !== srcId) {
      errors.push({
        globalId: rGid,
        reason: 'ambiguous-remote-source',
        message: `Remote row for ${rGid} belongs to source "${rSrc}", expected "${srcId}".`,
      });
      continue;
    }
    if (remoteByGlobalId.has(rGid)) {
      errors.push({
        globalId: rGid,
        reason: 'ambiguous-remote-duplicate',
        message: `Duplicate remote row returned for GlobalId "${rGid}".`,
      });
      continue;
    }
    const rawUpdatedAt = String(r.updatedAt ?? r.updated_at ?? '').trim();
    if (!rawUpdatedAt || !ISO_UPDATED_AT_RE.test(rawUpdatedAt) || Number.isNaN(Date.parse(rawUpdatedAt))) {
      errors.push({
        globalId: rGid,
        reason: 'missing-remote-version',
        message: `Existing remote row for GlobalId "${rGid}" is missing a valid updated_at timestamp.`,
      });
      continue;
    }
    remoteByGlobalId.set(rGid, {
      id: String(r.id ?? ''),
      sourceModelId: rSrc || srcId,
      ifcGlobalId: rGid,
      uniqueTag: serializeNullableUniqueTag(r.uniqueTag !== undefined ? r.uniqueTag : r.unique_tag),
      subTipo: serializeRegistryText(r.subTipo !== undefined ? r.subTipo : r.sub_tipo),
      tension: serializeRegistryText(r.tension !== undefined ? r.tension : r.tension),
      dimensions: registryDimensions(r.dimensions),
      escAcc: serializeRegistryText(r.escAcc !== undefined ? r.escAcc : r.esc_acc),
      updatedAt: rawUpdatedAt,
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      counts: {
        total: validation.eligibleElements.length,
        newCount: 0,
        changedCount: 0,
        needsApprovalCount: 0,
        unchangedCount: 0,
        conflictCount: 0,
      },
      newRows: [],
      changedRows: [],
      needsApprovalRows: [],
      unchangedRows: [],
      conflictRows: [],
      verifiedIdenticalRows: [],
      canCommit: false,
      buildWriteRows: () => [],
    };
  }

  const newRows = [];
  const changedRows = [];
  const needsApprovalRows = [];
  const unchangedRows = [];
  const conflictRows = [];
  const verifiedIdenticalRows = [];

  const sortedGids = Array.from(localByGlobalId.keys()).sort();
  for (const gid of sortedGids) {
    const local = localByGlobalId.get(gid);
    const remote = remoteByGlobalId.get(gid) || null;
    const knownVersion =
      knownVersionsByGlobalId instanceof Map ? String(knownVersionsByGlobalId.get(gid) ?? '').trim() : '';

    if (!remote) {
      if (knownVersion) {
        // Missing remotely, previously seen -> Conflict (never recreate automatically)
        conflictRows.push({
          modelId: local.modelId,
          localId: local.localId,
          ifcGlobalId: gid,
          uniqueTag: local.uniqueTag,
          conflictKind: 'remote-deleted',
          knownVersion,
          remoteVersion: '',
          message: `Row ${gid} (${local.uniqueTag || 'untagged'}) was previously synced at ${knownVersion} but is now missing in Supabase.`,
          diffs: computeFieldDiffs(local, { uniqueTag: null, subTipo: '', tension: '', escAcc: '' }),
        });
      } else {
        // Missing remotely, never seen -> insertOnly: true
        newRows.push({
          modelId: local.modelId,
          localId: local.localId,
          ifcGlobalId: gid,
          uniqueTag: local.uniqueTag,
          action: 'insert',
          writeRow: {
            ifcGlobalId: gid,
            uniqueTag: local.uniqueTag,
            subTipo: local.subTipo,
            tension: local.tension,
            escAcc: local.escAcc,
            ...(local.dimensions && {dimensions:local.dimensions}),
            insertOnly: true,
          },
        });
      }
      continue;
    }

    const diffs = computeFieldDiffs(local, remote);
    if (diffs.length === 0) {
      unchangedRows.push({
        modelId: local.modelId,
        localId: local.localId,
        ifcGlobalId: gid,
        uniqueTag: local.uniqueTag,
        remoteVersion: remote.updatedAt,
        action: 'skip',
      });
      verifiedIdenticalRows.push(remote);
      continue;
    }

    // Remote row exists and differs from local
    if (knownVersion) {
      if (knownVersion === remote.updatedAt) {
        changedRows.push({
          modelId: local.modelId,
          localId: local.localId,
          ifcGlobalId: gid,
          uniqueTag: local.uniqueTag,
          remoteTag: remote.uniqueTag,
          action: 'update',
          diffs,
          writeRow: {
            ifcGlobalId: gid,
            uniqueTag: local.uniqueTag,
            subTipo: local.subTipo,
            tension: local.tension,
            escAcc: local.escAcc,
            ...(local.dimensions && {dimensions:local.dimensions}),
            expectedUpdatedAt: knownVersion,
          },
        });
      } else {
        conflictRows.push({
          modelId: local.modelId,
          localId: local.localId,
          ifcGlobalId: gid,
          uniqueTag: local.uniqueTag,
          remoteTag: remote.uniqueTag,
          conflictKind: 'stale-version',
          knownVersion,
          remoteVersion: remote.updatedAt,
          message: `Row ${gid} (${local.uniqueTag || remote.uniqueTag || 'untagged'}) changed remotely (${knownVersion} -> ${remote.updatedAt}).`,
          diffs,
        });
      }
    } else {
      needsApprovalRows.push({
        modelId: local.modelId,
        localId: local.localId,
        ifcGlobalId: gid,
        uniqueTag: local.uniqueTag,
        remoteTag: remote.uniqueTag,
        remoteVersion: remote.updatedAt,
        action: 'update-unbaselined',
        diffs,
        writeRow: {
          ifcGlobalId: gid,
          uniqueTag: local.uniqueTag,
          subTipo: local.subTipo,
          tension: local.tension,
          escAcc: local.escAcc,
          ...(local.dimensions && {dimensions:local.dimensions}),
          expectedUpdatedAt: remote.updatedAt,
        },
      });
    }
  }

  const counts = {
    total: sortedGids.length,
    newCount: newRows.length,
    changedCount: changedRows.length,
    needsApprovalCount: needsApprovalRows.length,
    unchangedCount: unchangedRows.length,
    conflictCount: conflictRows.length,
  };

  const canCommit =
    conflictRows.length === 0 &&
    newRows.length + changedRows.length + needsApprovalRows.length > 0;

  function buildWriteRows({ approveUnbaselined = false } = {}) {
    if (conflictRows.length > 0) return [];
    if (needsApprovalRows.length > 0 && !approveUnbaselined) return [];
    return [
      ...newRows.map((r) => ({ ...r.writeRow })),
      ...changedRows.map((r) => ({ ...r.writeRow })),
      ...(approveUnbaselined ? needsApprovalRows.map((r) => ({ ...r.writeRow })) : []),
    ];
  }

  return {
    ok: true,
    errors: [],
    counts,
    newRows,
    changedRows,
    needsApprovalRows,
    unchangedRows,
    conflictRows,
    verifiedIdenticalRows,
    canCommit,
    buildWriteRows,
  };
}
