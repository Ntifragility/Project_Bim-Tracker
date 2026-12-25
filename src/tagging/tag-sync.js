// src/tagging/tag-sync.js
// Pure AVEVA-style ("Compare & Update") engineering tag registry reconciler.
// Zero DOM, zero browser storage, zero Three.js, zero network calls (docs/specs/tray/supabase-tag-sync.md R2).

import { deriveEscAccFromUniqueTag } from './material-dictionary.js';

const SYNC_FIELDS = ['subTipo', 'tension', 'escAcc'];

/**
 * Normalizes a UNIQUE TAG for case-insensitive, whitespace-tolerant matching.
 * @param {string} uniqueTag
 * @returns {string}
 */
export function normalizeUniqueTagKey(uniqueTag = '') {
  return String(uniqueTag ?? '').trim().toUpperCase();
}

function readElementUniqueTag(element) {
  return String(element?.elementTag ?? element?.componentId ?? '').trim();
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
