// src/tagging/excel-export-scope.js
// Pure, deterministic scope & tag-status resolver and workbook snapshot builder
// for visibility-aware Cable Tray Excel export.
// Zero DOM, zero Three.js, zero network calls.

import { isEligibleTrayElement } from './tag-sync.js';
import { compareNaturalTags } from './sequential-tagger.js';
import {
  deriveEscAccFromUniqueTag,
  resolveMaterialDescription,
  roundUpMetrado1,
} from './material-dictionary.js';

export const EXPORT_SCOPES = Object.freeze({
  VISIBLE: 'visible',
  SELECTED: 'selected',
  ALL: 'all',
});

export const EXPORT_TAG_FILTERS = Object.freeze({
  ALL: 'all',
  TAGGED: 'tagged',
  UNTAGGED: 'untagged',
});

export const DEFAULT_EXPORT_OPTIONS = Object.freeze({
  scope: EXPORT_SCOPES.VISIBLE,
  tagStatus: EXPORT_TAG_FILTERS.ALL,
});

export function getCandidateKey(modelId, localId) {
  return `${String(modelId ?? '').trim()}:${Number(localId)}`;
}

/**
 * A nonblank effective CCP_Tag_Unico (elementTag) defines Tagged.
 * Never substitutes ComponentId, SystemTag, or GlobalId for a blank tag.
 */
export function isCandidateTagged(candidate) {
  if (!candidate || candidate.delete === true) return false;
  return String(candidate.elementTag ?? '').trim().length > 0;
}

function toIdSet(ids) {
  if (ids instanceof Set) return new Set(Array.from(ids, Number).filter(Number.isFinite));
  if (Array.isArray(ids)) return new Set(ids.map(Number).filter(Number.isFinite));
  return new Set();
}

function normalizeModelIdMapToKeySet(modelIdMap = {}) {
  const keys = new Set();
  if (!modelIdMap || typeof modelIdMap !== 'object') return keys;
  for (const [modelId, ids] of Object.entries(modelIdMap)) {
    const cleanModelId = String(modelId ?? '').trim();
    if (!cleanModelId) continue;
    for (const localId of toIdSet(ids)) {
      keys.add(getCandidateKey(cleanModelId, localId));
    }
  }
  return keys;
}

function normalizeIsolatedSets(isolatedMap = {}) {
  const out = new Map();
  if (!isolatedMap || typeof isolatedMap !== 'object') return out;
  for (const [modelId, ids] of Object.entries(isolatedMap)) {
    const cleanModelId = String(modelId ?? '').trim();
    if (!cleanModelId) continue;
    const set = toIdSet(ids);
    if (set.size > 0) out.set(cleanModelId, set);
  }
  return out;
}

/**
 * Evaluates effective export visibility for a single item:
 * - Whole model must be visible
 * - Item must pass visibility.isItemVisible(modelId, localId) (Hide, Isolate, Hide Tagged)
 * - Ghosted context outside isolation is EXCLUDED when isolationMode is 'ghost' or 'hard'
 * - Fails closed (throws) if visibility state is unavailable
 */
export function isCandidateEffectivelyVisible(candidate, visibilityState) {
  if (!visibilityState || typeof visibilityState.isItemVisible !== 'function') {
    throw new Error('Visibility state is unavailable; cannot resolve visible elements.');
  }
  const modelId = String(candidate?.modelId ?? '').trim();
  const localId = Number(candidate?.localId);
  if (!modelId || !Number.isFinite(localId)) return false;

  if (visibilityState.visibleModelIds && !visibilityState.visibleModelIds.has(modelId)) {
    return false;
  }

  const itemVisible = Boolean(visibilityState.isItemVisible(modelId, localId));
  if (!itemVisible) return false;

  const isoMode = String(visibilityState.isolationMode ?? 'none');
  if (isoMode === 'hard' || isoMode === 'ghost') {
    const isoSets = visibilityState._isolatedSets || normalizeIsolatedSets(visibilityState.isolatedMap);
    const set = isoSets.get(modelId);
    return Boolean(set && set.has(localId));
  }

  return true;
}

/**
 * Filters raw model candidates using positive tray/fitting eligibility and deduplicates
 * by runtime (modelId, localId). Does not require GlobalId or database sync.
 */
export function filterAndDedupeExportCandidates(rawCandidates = []) {
  const seen = new Set();
  const out = [];
  for (const raw of rawCandidates || []) {
    if (!raw || typeof raw !== 'object') continue;
    const modelId = String(raw.modelId ?? '').trim();
    const localId = Number(raw.localId);
    if (!modelId || !Number.isInteger(localId)) continue;
    const key = getCandidateKey(modelId, localId);
    if (seen.has(key)) continue;
    if (!isEligibleTrayElement(raw)) continue;
    seen.add(key);

    const elementTag = raw.delete === true ? '' : String(raw.elementTag ?? '').trim();
    out.push({
      key,
      modelId,
      localId,
      modelName: String(raw.modelName ?? ''),
      globalId: String(raw.globalId ?? ''),
      ifcClass: String(raw.ifcClass || raw.ifcClassUpper || raw.type || ''),
      type: String(raw.type || raw.ifcClass || ''),
      name: String(raw.name ?? ''),
      family: String(raw.family ?? ''),
      typeName: String(raw.typeName ?? ''),
      elementTag,
      systemTag: String(raw.systemTag ?? '').trim(),
      plano: String(raw.plano ?? '').trim(),
      rev: String(raw.rev ?? '').trim(),
      subTipo: String(raw.subTipo ?? '').trim(),
      escAcc: String(raw.escAcc ?? '').trim(),
      tension: String(raw.tension ?? '').trim(),
      tipoMaterial: String(raw.tipoMaterial ?? '').trim(),
      width: raw.width ?? '',
      length: raw.length ?? '',
    });
  }
  return out;
}

function compareExportCandidates(a, b) {
  const tagA = a.elementTag;
  const tagB = b.elementTag;
  if (tagA && tagB) {
    const cmp = compareNaturalTags(tagA, tagB);
    if (cmp !== 0) return cmp;
  } else if (tagA && !tagB) {
    return -1;
  } else if (!tagA && tagB) {
    return 1;
  }
  const planoCmp = a.plano.localeCompare(b.plano, undefined, { numeric: true, sensitivity: 'base' });
  if (planoCmp !== 0) return planoCmp;
  const modelCmp = a.modelName.localeCompare(b.modelName, undefined, { numeric: true, sensitivity: 'base' });
  if (modelCmp !== 0) return modelCmp;
  const idCmp = a.localId - b.localId;
  if (idCmp !== 0) return idCmp;
  return a.modelId.localeCompare(b.modelId);
}

function matchesTagFilter(tagged, tagStatus) {
  if (tagStatus === EXPORT_TAG_FILTERS.TAGGED) return tagged;
  if (tagStatus === EXPORT_TAG_FILTERS.UNTAGGED) return !tagged;
  return true;
}

/**
 * Pure single-source-of-truth resolver used by BOTH the Export Excel dialog (live counts)
 * and the actual Excel export execution.
 */
export function resolveExcelExportSelection(
  rawCandidates = [],
  options = {},
  runtimeState = {},
) {
  const scope = Object.values(EXPORT_SCOPES).includes(options.scope)
    ? options.scope
    : DEFAULT_EXPORT_OPTIONS.scope;
  const tagStatus = Object.values(EXPORT_TAG_FILTERS).includes(options.tagStatus)
    ? options.tagStatus
    : DEFAULT_EXPORT_OPTIONS.tagStatus;
  const indexing = Boolean(runtimeState.indexing);

  const eligible = filterAndDedupeExportCandidates(rawCandidates);
  const selectedKeys = normalizeModelIdMapToKeySet(runtimeState.selectedModelIdMap);

  const visState = runtimeState.visibilityState
    ? {
        ...runtimeState.visibilityState,
        _isolatedSets: normalizeIsolatedSets(runtimeState.visibilityState.isolatedMap),
      }
    : null;

  let visibilityError = runtimeState.visibilityError ? String(runtimeState.visibilityError) : '';

  const byScope = {
    visible: { all: 0, tagged: 0, untagged: 0 },
    selected: { all: 0, tagged: 0, untagged: 0, hiddenAll: 0, hiddenTagged: 0, hiddenUntagged: 0 },
    all: { all: 0, tagged: 0, untagged: 0 },
  };

  const matched = [];
  for (const item of eligible) {
    const tagged = isCandidateTagged(item);
    const isSelected = selectedKeys.has(item.key);
    let isVisible = false;
    if (!visibilityError) {
      try {
        isVisible = isCandidateEffectivelyVisible(item, visState);
      } catch (err) {
        visibilityError = err?.message || 'Visibility state could not be resolved.';
      }
    }

    // Tally 'all'
    byScope.all.all += 1;
    if (tagged) byScope.all.tagged += 1;
    else byScope.all.untagged += 1;

    // Tally 'visible'
    if (!visibilityError && isVisible) {
      byScope.visible.all += 1;
      if (tagged) byScope.visible.tagged += 1;
      else byScope.visible.untagged += 1;
    }

    // Tally 'selected' (including retained hidden selections)
    if (isSelected) {
      byScope.selected.all += 1;
      if (tagged) byScope.selected.tagged += 1;
      else byScope.selected.untagged += 1;
      if (!visibilityError && !isVisible) {
        byScope.selected.hiddenAll += 1;
        if (tagged) byScope.selected.hiddenTagged += 1;
        else byScope.selected.hiddenUntagged += 1;
      }
    }

    const inScope =
      scope === EXPORT_SCOPES.ALL
        ? true
        : scope === EXPORT_SCOPES.SELECTED
          ? isSelected
          : !visibilityError && isVisible;

    if (inScope && matchesTagFilter(tagged, tagStatus)) {
      matched.push({
        ...item,
        isTagged: tagged,
        isVisible: visibilityError ? null : isVisible,
        isSelected,
      });
    }
  }

  matched.sort(compareExportCandidates);

  const selectedHiddenCount =
    tagStatus === EXPORT_TAG_FILTERS.TAGGED
      ? byScope.selected.hiddenTagged
      : tagStatus === EXPORT_TAG_FILTERS.UNTAGGED
        ? byScope.selected.hiddenUntagged
        : byScope.selected.hiddenAll;

  let canExport = true;
  let disabledReason = '';
  if (indexing) {
    canExport = false;
    disabledReason = 'Model indexing is still in progress. Wait for indexing to finish before exporting.';
  } else if (visibilityError && scope === EXPORT_SCOPES.VISIBLE) {
    canExport = false;
    disabledReason = `Visibility error: ${visibilityError}`;
  } else if (matched.length === 0) {
    canExport = false;
    if (eligible.length === 0) {
      disabledReason = 'No eligible cable tray or fitting elements are loaded.';
    } else if (scope === EXPORT_SCOPES.SELECTED && byScope.selected.all === 0) {
      disabledReason = 'No eligible cable tray elements are currently selected.';
    } else if (scope === EXPORT_SCOPES.VISIBLE && byScope.visible.all === 0) {
      disabledReason = 'No eligible cable tray elements are currently visible.';
    } else if (tagStatus === EXPORT_TAG_FILTERS.TAGGED) {
      disabledReason = `No tagged elements match the "${scope}" scope.`;
    } else if (tagStatus === EXPORT_TAG_FILTERS.UNTAGGED) {
      disabledReason = `No untagged elements match the "${scope}" scope.`;
    } else {
      disabledReason = 'No elements match the selected export filter.';
    }
  }

  // Deterministic signature of matched identities & effective values to detect preview->confirm drift
  const signature = [
    scope,
    tagStatus,
    String(matched.length),
    matched
      .map(
        (m) =>
          `${m.key}|${m.elementTag}|${m.plano}|${m.rev}|${m.subTipo}|${m.escAcc}|${m.tension}|${m.tipoMaterial}|${m.systemTag}`,
      )
      .join(';'),
  ].join('::');

  return {
    ok: !visibilityError || scope !== EXPORT_SCOPES.VISIBLE,
    scope,
    tagStatus,
    indexing,
    visibilityError,
    canExport,
    disabledReason,
    items: matched,
    signature,
    counts: {
      totalEligible: eligible.length,
      matchedCount: matched.length,
      selectedHiddenCount,
      byScope,
    },
  };
}

/**
 * Builds the 1:1 ordered workbook snapshot (mainRows for Bandejas, detailRows for Detalle)
 * from frozen candidate items and resolved dimensions. Never silently skips rows,
 * never substitutes ComponentId/SystemTag/GlobalId for a blank tag, preserves 0 as numeric.
 */
export function buildTrayScheduleSnapshotRows(
  frozenItems = [],
  dimensionsByKey = new Map(),
  { customDictRules = [] } = {},
) {
  const mainRows = [];
  const detailRows = [];
  let missingDimensionsCount = 0;
  let missingMappedSourcesCount = 0;
  let unknownUnitCount = 0;
  let missingGlobalIdCount = 0;

  for (const item of frozenItems || []) {
    const dims =
      (dimensionsByKey instanceof Map ? dimensionsByKey.get(item.key) : dimensionsByKey?.[item.key]) ||
      { Width: item.width ?? '', Length: item.length ?? '' };

    const rawWidth = dims.Width ?? '';
    const rawLength = dims.Length ?? '';
    if (rawWidth === '' && rawLength === '') {
      missingDimensionsCount += 1;
    }
    if (dims.widthStatus === 'missing' || dims.lengthStatus === 'missing') {
      missingMappedSourcesCount += 1;
    }
    if (dims.widthStatus === 'unknown-unit' || dims.lengthStatus === 'unknown-unit') {
      unknownUnitCount += 1;
    }
    if (!item.globalId) {
      missingGlobalIdCount += 1;
    }

    // Strict canonical tag: NEVER substitute ComponentId, SystemTag, or GlobalId for a blank tag
    const uniqueTag = String(item.elementTag ?? '').trim();
    const systemTag = String(item.systemTag ?? '').trim();
    const escAcc = item.escAcc || (uniqueTag ? deriveEscAccFromUniqueTag(uniqueTag) : '');
    const tension = String(item.tension ?? '').trim();
    const tipoMaterial = String(item.tipoMaterial ?? '').trim();
    const descripcionMaterial = resolveMaterialDescription(item, customDictRules);
    const metrado = roundUpMetrado1(rawLength);

    mainRows.push({
      plano: item.plano || '',
      rev: item.rev || '',
      uniqueTag,
      tension,
      escAcc,
      systemTag,
      ancho: rawWidth,
      longitud: rawLength,
      subTipo: item.subTipo || '',
      tipoMaterial,
      descripcionMaterial,
      metrado,
    });

    detailRows.push({
      'PLANO': item.plano || '',
      'REV': item.rev || '',
      'UNIQUE TAG': uniqueTag,
      'TENSION': tension,
      'ESC/ACC': escAcc,
      'SYSTEM TAG': systemTag,
      'ANCHO': rawWidth,
      'LONGITUD': rawLength,
      'SUB_TIPO': item.subTipo || '',
      'TIPO DE MATERIAL': tipoMaterial,
      'DESCRIPCION DE MATERIAL': descripcionMaterial,
      'METRADO': metrado,
      ...(dims.widthSourceLabel ? { 'Width_Source': dims.widthSourceLabel } : {}),
      ...(dims.lengthSourceLabel ? { 'Length_Source': dims.lengthSourceLabel } : {}),
      'IFC_Type': item.type || item.ifcClass || '',
      'Element_Name': item.name || '',
      'IFC_GlobalId': item.globalId || '',
      'Local_ID': item.localId,
      'Model': item.modelName || item.modelId || '',
    });
  }

  const warnings = [];
  if (missingMappedSourcesCount > 0) {
    warnings.push(
      `${missingMappedSourcesCount} element${missingMappedSourcesCount === 1 ? '' : 's'} had a missing mapped Width/Length source (left blank)`,
    );
  }
  if (unknownUnitCount > 0) {
    warnings.push(
      `${unknownUnitCount} element${unknownUnitCount === 1 ? '' : 's'} had an unknown dimension unit (left blank)`,
    );
  }
  if (missingDimensionsCount > 0) {
    warnings.push(`${missingDimensionsCount} element${missingDimensionsCount === 1 ? '' : 's'} missing Width/Length`);
  }
  if (missingGlobalIdCount > 0) {
    warnings.push(`${missingGlobalIdCount} element${missingGlobalIdCount === 1 ? '' : 's'} missing IFC_GlobalId`);
  }

  return {
    mainRows,
    detailRows,
    warnings,
    missingDimensionsCount,
    missingMappedSourcesCount,
    unknownUnitCount,
    missingGlobalIdCount,
  };
}
