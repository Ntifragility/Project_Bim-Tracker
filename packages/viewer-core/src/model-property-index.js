// packages/viewer-core/src/model-property-index.js
// Incremental non-blocking property & dimension indexer over loaded FragmentsModels
// (.ifc, .frag, and streamed .fragbundle chunks). Feeds Navisworks Selection Tree,
// Find Items, and Select Same across both Cable Tray Viewer and Conduit Takeoff.

import {
  extractElementIdentityAndDimensions,
  isSpatialContainerCategory,
  isNonSelectableMetadataCategory,
  makeElementKey,
  unwrapIfcValue,
  buildStandardTree,
  buildCompactTree,
  buildPropertiesTree,
  buildSetsTree,
  buildPropertyCatalog,
  evaluateFindItemsQuery,
  computeSelectSamePresets,
} from "./navisworks-query.js";
import { buildCustomTree, suggestCustomFieldValues } from "./custom-tree.js";
import { buildCustomFieldCatalog, inheritParentAggregateProperties } from "./native-property-resolver.js";
import {
  SAVED_SET_SCHEMA_VERSION,
  createInMemorySetsRepository,
  normalizeSearchSetDefinition,
  resolveSelectionSetMembers,
  serializeSelectionSetMembers,
} from "./saved-sets-repository.js";
import { evaluateCascadingFilter } from "./cascading-filter.js";

const BATCH_SIZE = 400;

function collectSpatialStoreyMap(
  node,
  currentStorey = "",
  storeyById = new Map(),
  allIds = new Set(),
  parentElementId = null,
  parentElementById = new Map(),
  inheritedCat = "",
) {
  if (!node || typeof node !== "object") return;
  const ownCat = String(unwrapIfcValue(node.category) || "").trim().toUpperCase();
  const cat = ownCat || inheritedCat;
  const localId = Number(unwrapIfcValue(node.localId));
  const rawName = String(unwrapIfcValue(node.name) || "").trim();

  let nextStorey = currentStorey;
  if (cat === "IFCBUILDINGSTOREY") {
    nextStorey = rawName || (Number.isFinite(localId) ? `Storey #${localId}` : "Storey");
  }

  const isSpatial = isSpatialContainerCategory(cat);
  let nextParentElementId = isSpatial ? null : parentElementId;
  if (Number.isFinite(localId) && localId > 0 && !isSpatial) {
    allIds.add(localId);
    if (nextStorey && !storeyById.has(localId)) {
      storeyById.set(localId, nextStorey);
    }
    if (parentElementId !== null && parentElementId !== localId && !parentElementById.has(localId)) {
      parentElementById.set(localId, parentElementId);
    }
    nextParentElementId = localId;
  }

  // Category wrapper nodes (localId == null, ownCat != "") pass ownCat down to their direct children
  const childInheritedCat = !Number.isFinite(localId) || localId <= 0 ? ownCat : "";
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectSpatialStoreyMap(child, nextStorey, storeyById, allIds, nextParentElementId, parentElementById, childInheritedCat);
    }
  }
}

export function createModelPropertyIndex({ fragments = null } = {}) {
  // modelId -> { modelId, modelName, model, visible, status: 'idle'|'indexing'|'ready', records: Map<localId, Record>, generation: number }
  const modelsMap = new Map();
  const listeners = new Set();
  let setsRepo = createInMemorySetsRepository();
  let setsEpoch = 0;
  let savedSets = [];
  let cascadingCacheRev = -1;
  const cascadingCache = new Map();
  // A domain can project live measurements without mutating indexed records.
  let queryProjection = null;
  function setQueryProjection(fn) {
    queryProjection = fn;
    cascadingCache.clear();
  }

  let overlayProvider = null; // optional (modelId, localId, record) => extraProps
  let generationCounter = 0;
  let indexRevision = 0;
  let customTreeCacheRev = -1;
  const customTreeCache = new Map();
  let customCatalogCacheRev = -1;
  let customCatalogCache = null;

  function emitChange() {
    indexRevision += 1;
    customTreeCache.clear();
    customTreeCacheRev = indexRevision;
    customCatalogCache = null;
    customCatalogCacheRev = -1;
    for (const fn of listeners) {
      try {
        fn();
      } catch (err) {
        console.warn("[ModelPropertyIndex] listener error:", err);
      }
    }
  }

  function resolveModelId(model, explicitId = null) {
    return String(explicitId || model?.modelId || model?.uuid || model?.name || "model");
  }

  function resolveDisplayName(model, modelId, explicitName = null) {
    const raw = String(explicitName || model?.name || modelId);
    return raw.startsWith("chunk::") ? raw.replace(/^chunk::[^:]*::/, "") : raw;
  }

  async function discoverCandidateLocalIds(model) {
    const storeyById = new Map();
    const candidateSet = new Set();
    const parentElementById = new Map();

    if (typeof model?.getSpatialStructure === "function") {
      try {
        const tree = await model.getSpatialStructure();
        collectSpatialStoreyMap(tree, "", storeyById, candidateSet, null, parentElementById);
      } catch {
        /* spatial structure optional on raw chunks */
      }
    }

    if (typeof model?.getItemsOfCategories === "function") {
      try {
        const catMap = await model.getItemsOfCategories([/.*/]);
        for (const [catName, ids] of Object.entries(catMap || {})) {
          if (isNonSelectableMetadataCategory(catName)) continue;
          if (Array.isArray(ids)) {
            for (const id of ids) {
              const num = Number(id);
              if (Number.isFinite(num) && num > 0) candidateSet.add(num);
            }
          }
        }
      } catch {
        /* fallback below */
      }
    }

    if (candidateSet.size === 0 && typeof model?.getItemsIdsWithGeometry === "function") {
      try {
        const geomIds = await model.getItemsIdsWithGeometry();
        for (const id of geomIds || []) {
          const num = Number(id);
          if (Number.isFinite(num) && num > 0) candidateSet.add(num);
        }
      } catch {
        /* noop */
      }
    }

    // Resolve human-readable storey names if spatial tree nodes carried null names
    const unnamedStoreyIds = [];
    for (const [, stName] of storeyById.entries()) {
      const m = /^Storey #(\d+)$/.exec(stName);
      if (m) unnamedStoreyIds.push(Number(m[1]));
    }
    if (unnamedStoreyIds.length > 0 && typeof model?.getItemsData === "function") {
      try {
        const uniqueStoreyIds = [...new Set(unnamedStoreyIds)];
        const stData = await model.getItemsData(uniqueStoreyIds, { attributesDefault: true });
        const nameLookup = new Map();
        uniqueStoreyIds.forEach((sid, idx) => {
          const nm = unwrapIfcValue(stData?.[idx]?.Name);
          if (nm && String(nm).trim()) nameLookup.set(`Storey #${sid}`, String(nm).trim());
        });
        if (nameLookup.size > 0) {
          for (const [lid, stName] of storeyById.entries()) {
            if (nameLookup.has(stName)) storeyById.set(lid, nameLookup.get(stName));
          }
        }
      } catch {
        /* keep fallback label */
      }
    }

    return {
      localIds: Array.from(candidateSet).sort((a, b) => a - b),
      storeyById,
      parentElementById,
    };
  }

  async function detectProjectLengthUnit(model) {
    if (typeof model?.getItemsOfCategories !== "function" || typeof model?.getItemsData !== "function") {
      return "";
    }
    try {
      const unitCats = await model.getItemsOfCategories([/IFCSIUNIT/i, /IFCCONVERSIONBASEDUNIT/i]);
      const ids = [];
      for (const arr of Object.values(unitCats || {})) {
        if (Array.isArray(arr)) {
          for (const id of arr) {
            const n = Number(id);
            if (Number.isFinite(n) && n > 0) ids.push(n);
          }
        }
      }
      if (ids.length === 0) return "";
      const items = await model.getItemsData(ids.slice(0, 32), { attributesDefault: true });
      for (const item of items || []) {
        const unitType = String(unwrapIfcValue(item?.UnitType) || "").trim().toUpperCase();
        if (unitType !== "LENGTHUNIT") continue;
        const prefix = String(unwrapIfcValue(item?.Prefix) || "").trim().toUpperCase();
        const name = String(unwrapIfcValue(item?.Name) || "").trim().toUpperCase();
        if (prefix || name) return prefix ? `${prefix}_${name}` : name;
      }
    } catch {
      /* unit detection optional */
    }
    return "";
  }

  async function indexModel(model, { modelId: explicitId = null, modelName: explicitName = null, visible = true } = {}) {
    if (!model) return null;
    const modelId = resolveModelId(model, explicitId);
    const modelName = resolveDisplayName(model, modelId, explicitName);
    const gen = ++generationCounter;

    const entry = {
      modelId,
      modelName,
      model,
      visible: visible !== false,
      status: "indexing",
      indexedCount: 0,
      totalCount: 0,
      records: new Map(),
      parentElementById: new Map(),
      generation: gen,
    };
    modelsMap.set(modelId, entry);
    emitChange();

    try {
      const [{ localIds, storeyById, parentElementById }, projectLengthUnit] = await Promise.all([
        discoverCandidateLocalIds(model),
        detectProjectLengthUnit(model),
      ]);
      if (modelsMap.get(modelId)?.generation !== gen) return null;

      entry.totalCount = localIds.length;
      entry.parentElementById = parentElementById || new Map();

      for (let offset = 0; offset < localIds.length; offset += BATCH_SIZE) {
        if (modelsMap.get(modelId)?.generation !== gen) return null;
        const batchIds = localIds.slice(offset, offset + BATCH_SIZE);

        let dataItems = [];
        if (typeof model.getItemsData === "function") {
          try {
            dataItems = await model.getItemsData(batchIds, {
              attributesDefault: true,
              relations: {
                IsDefinedBy: { attributes: true, relations: true },
                IsTypedBy: { attributes: true, relations: true },
                DefinesOccurrence: { attributes: true, relations: true },
                ContainedInStructure: { attributes: true, relations: false },
              },
              relationsDefault: { attributes: false, relations: false },
            });
          } catch {
            dataItems = [];
          }
        }

        let boxes = [];
        if (typeof model.getBoxes === "function") {
          try {
            boxes = await model.getBoxes(batchIds);
          } catch {
            boxes = [];
          }
        }

        for (let i = 0; i < batchIds.length; i++) {
          const lid = batchIds[i];
          const rawData = dataItems?.[i] || {};
          const catUpper = String(unwrapIfcValue(rawData?._category) || "").trim().toUpperCase();
          if (isNonSelectableMetadataCategory(catUpper)) continue;

          const box = boxes?.[i];
          let boxSizeM = null;
          if (box && typeof box.isEmpty === "function" && !box.isEmpty() && box.min && box.max) {
            boxSizeM = {
              x: Math.abs(box.max.x - box.min.x),
              y: Math.abs(box.max.y - box.min.y),
              z: Math.abs(box.max.z - box.min.z),
            };
          }

          const extraProps = typeof overlayProvider === "function" ? overlayProvider(modelId, lid) : null;
          const record = extractElementIdentityAndDimensions(rawData, {
            modelId,
            modelName,
            localId: lid,
            storey: storeyById.get(lid) || "",
            boxSizeM,
            extraProps,
            projectLengthUnit,
          });
          entry.records.set(lid, record);
        }

        entry.indexedCount = Math.min(localIds.length, offset + batchIds.length);
        if (offset + BATCH_SIZE < localIds.length) {
          emitChange();
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }

      if (modelsMap.get(modelId)?.generation === gen) {
        inheritParentAggregateProperties(entry.records, entry.parentElementById);
        entry.status = "ready";
        emitChange();
      }
      return entry;
    } catch (err) {
      console.warn(`[ModelPropertyIndex] Failed indexing model ${modelId}:`, err);
      if (modelsMap.get(modelId)?.generation === gen) {
        inheritParentAggregateProperties(entry.records, entry.parentElementById);
        entry.status = "ready";
        emitChange();
      }
      return entry;
    }
  }

  /**
   * Synchronizes with live `fragments.list` / `fragments.core.models.list` so any model
   * or streamed `.fragbundle` chunk loaded outside `engine.loadIfc` / `loadFrag` is indexed,
   * and any unloaded chunk is pruned automatically.
   */
  function resolveLiveFragmentsList() {
    try {
      return fragments?.list || fragments?.core?.models?.list || null;
    } catch {
      return null;
    }
  }

  function syncFromFragments() {
    const liveList = resolveLiveFragmentsList();
    if (!liveList || typeof liveList.entries !== "function") return;

    const seenIds = new Set();
    for (const [key, model] of liveList.entries()) {
      const modelId = resolveModelId(model, key);
      seenIds.add(modelId);
      const objVisible = model?.object ? model.object.visible !== false : true;
      if (!modelsMap.has(modelId)) {
        void indexModel(model, { modelId, visible: objVisible });
      } else {
        const entry = modelsMap.get(modelId);
        if (entry.visible !== objVisible) {
          entry.visible = objVisible;
        }
      }
    }

    let removed = false;
    for (const existingId of Array.from(modelsMap.keys())) {
      // Only auto-prune if liveList actually manages models and no longer has this ID
      if (seenIds.size > 0 && !seenIds.has(existingId)) {
        modelsMap.delete(existingId);
        removed = true;
      }
    }
    if (removed) emitChange();
  }

  function removeModel(modelId) {
    if (modelsMap.delete(String(modelId))) {
      emitChange();
      return true;
    }
    return false;
  }

  function setModelVisibility(modelId, visible) {
    const entry = modelsMap.get(String(modelId));
    if (!entry) return;
    const next = Boolean(visible);
    if (entry.visible !== next) {
      entry.visible = next;
      emitChange();
    }
  }

  function setModelDisplayName(modelId, displayName) {
    const entry = modelsMap.get(String(modelId));
    if (!entry || !displayName) return;
    const next = String(displayName);
    if (entry.modelName === next) return;
    entry.modelName = next;
    for (const rec of entry.records.values()) {
      rec.modelName = next;
      if (rec.properties?.Identity) {
        rec.properties.Identity.Model = next;
      }
    }
    emitChange();
  }

  function setOverlayPropertiesProvider(providerFn) {
    overlayProvider = typeof providerFn === "function" ? providerFn : null;
    refreshOverlayProperties();
  }

  function refreshOverlayProperties() {
    if (!overlayProvider) return;
    for (const entry of modelsMap.values()) {
      for (const [lid, rec] of entry.records.entries()) {
        const extra = overlayProvider(entry.modelId, lid);
        if (extra && typeof extra === "object") {
          for (const [cat, bag] of Object.entries(extra)) {
            if (!bag || typeof bag !== "object") continue;
            const clean = {};
            for (const [k, v] of Object.entries(bag)) {
              if (v !== undefined && v !== null && String(v).trim() !== "") {
                clean[k] = String(v);
              }
            }
            if (Object.keys(clean).length > 0) {
              rec.properties[cat] = clean;
            } else {
              delete rec.properties[cat];
            }
          }
        }
      }
    }
    emitChange();
  }

  function getRecords({ visibleOnly = true } = {}) {
    syncFromFragments();
    const out = [];
    for (const entry of modelsMap.values()) {
      const objVisible = entry.model?.object ? entry.model.object.visible !== false : true;
      if (visibleOnly && (!entry.visible || !objVisible)) continue;
      for (const rec of entry.records.values()) {
        out.push(rec);
      }
    }
    return out;
  }

  function getRecord(modelId, localId) {
    const entry = modelsMap.get(String(modelId));
    if (!entry) return null;
    return entry.records.get(Number(localId)) || null;
  }

  function getRecordByKey(key) {
    const idx = String(key || "").lastIndexOf(":");
    if (idx <= 0) return null;
    return getRecord(key.slice(0, idx), Number(key.slice(idx + 1)));
  }

  function getStatus() {
    let indexing = false;
    let totalCount = 0;
    let indexedCount = 0;
    for (const entry of modelsMap.values()) {
      if (entry.status === "indexing") indexing = true;
      totalCount += entry.totalCount || entry.records.size;
      indexedCount += entry.records.size;
    }
    return {
      indexing,
      modelCount: modelsMap.size,
      indexedCount,
      totalCount,
    };
  }

  function getTree(mode = "standard", { filterText = "", visibleOnly = true } = {}) {
    const records = getRecords({ visibleOnly });
    switch (mode) {
      case "compact":
        return buildCompactTree(records, { filterText });
      case "properties":
        return buildPropertiesTree(records, { filterText });
      case "sets":
        return buildSetsTree(savedSets, records);
      case "standard":
      default:
        return buildStandardTree(records, { filterText });
    }
  }

  function getPropertyCatalog({ visibleOnly = true } = {}) {
    return buildPropertyCatalog(getRecords({ visibleOnly }));
  }

  function findItems({ scopeKeys = null, rules = [], toleranceMm = 1.0, matchCase = false, visibleOnly = true } = {}) {
    const records = getRecords({ visibleOnly });
    return evaluateFindItemsQuery({
      records: queryProjection?.(records, rules) ?? records,
      scopeKeys,
      rules,
      toleranceMm,
      matchCase,
    });
  }

  function getSelectSamePresets(modelId, localId, { toleranceMm = 1.0, visibleOnly = true } = {}) {
    const anchor = getRecord(modelId, localId);
    if (!anchor) return [];
    return computeSelectSamePresets(anchor, getRecords({ visibleOnly }), { toleranceMm });
  }

  function getSavedSets() {
    return [...savedSets];
  }

  function getSetsRepositoryInfo() {
    return { durable: Boolean(setsRepo?.durable), count: savedSets.length };
  }

  async function refreshSavedSets() {
    const epoch = ++setsEpoch;
    const rows = await setsRepo.list();
    if (epoch !== setsEpoch) return getSavedSets();
    savedSets = Array.isArray(rows) ? rows : [];
    emitChange();
    return getSavedSets();
  }

  function setSetsRepository(nextRepo, { clearExisting = true } = {}) {
    setsEpoch += 1;
    setsRepo = nextRepo || createInMemorySetsRepository();
    if (clearExisting) {
      savedSets = [];
      emitChange();
    }
    return refreshSavedSets();
  }

  function buildRecordsByKeyMap(visibleOnly = false) {
    const map = new Map();
    for (const r of getRecords({ visibleOnly })) map.set(r.key, r);
    return map;
  }

  function saveSearchSet({
    id = null,
    name,
    rules,
    toleranceMm = 1.0,
    matchCase = false,
    scopeKeys = null,
    filterText = "",
  }) {
    const cleanName = String(name || "").trim() || `Search Set ${savedSets.length + 1}`;
    const definition = normalizeSearchSetDefinition({
      rules,
      toleranceMm,
      matchCase,
      scopeKeys,
      filterText,
    });
    const draft = {
      ...(id ? { id } : {}),
      name: cleanName,
      kind: "search",
      schemaVersion: SAVED_SET_SCHEMA_VERSION,
      definition,
      // Legacy top-level mirror for callers reading .rules directly
      rules: definition.rules,
      toleranceMm: definition.toleranceMm,
      matchCase: definition.matchCase,
      filterText: definition.filterText,
    };

    if (!setsRepo?.durable) {
      // Synchronous optimistic path for in-memory anonymous sessions (preserves sync callers)
      const syncId = draft.id || `set_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const record = { ...draft, id: syncId, revision: 1 };
      void setsRepo.create(record).catch(() => {});
      savedSets = [...savedSets, record];
      emitChange();
      return record;
    }

    const epoch = setsEpoch;
    return setsRepo.create(draft).then((saved) => {
      if (epoch !== setsEpoch) return saved;
      const hydrated = {
        ...saved,
        rules: saved.definition?.rules || [],
        toleranceMm: saved.definition?.toleranceMm ?? 1.0,
        matchCase: Boolean(saved.definition?.matchCase),
        filterText: saved.definition?.filterText || "",
      };
      savedSets = [hydrated, ...savedSets.filter((s) => s.id !== hydrated.id)];
      emitChange();
      return hydrated;
    });
  }

  function saveSelectionSet({ id = null, name, elementKeys = [], members = null }) {
    const cleanName = String(name || "").trim() || `Selection Set ${savedSets.length + 1}`;
    const serialized = Array.isArray(members)
      ? { schemaVersion: SAVED_SET_SCHEMA_VERSION, members, skipped: [] }
      : serializeSelectionSetMembers(elementKeys, buildRecordsByKeyMap(false));

    const definition = {
      schemaVersion: SAVED_SET_SCHEMA_VERSION,
      members: serialized.members,
    };
    const draft = {
      ...(id ? { id } : {}),
      name: cleanName,
      kind: "selection",
      schemaVersion: SAVED_SET_SCHEMA_VERSION,
      definition,
      elementKeys: Array.from(new Set(elementKeys)),
    };

    if (!setsRepo?.durable) {
      const syncId = draft.id || `set_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const record = { ...draft, id: syncId, revision: 1 };
      void setsRepo.create(record).catch(() => {});
      savedSets = [...savedSets, record];
      emitChange();
      return record;
    }

    const epoch = setsEpoch;
    return setsRepo.create(draft).then((saved) => {
      if (epoch !== setsEpoch) return saved;
      savedSets = [saved, ...savedSets.filter((s) => s.id !== saved.id)];
      emitChange();
      return saved;
    });
  }

  async function updateSavedSet(setId, patch = {}) {
    const existing = savedSets.find((s) => s.id === setId);
    if (!existing) throw new Error("Saved set not found.");
    const nextPatch = {};
    if (patch.name !== undefined) nextPatch.name = String(patch.name).trim();
    if (existing.kind === "search" && (patch.rules !== undefined || patch.definition !== undefined || patch.filterText !== undefined)) {
      const def = normalizeSearchSetDefinition(
        patch.definition || {
          rules: patch.rules ?? existing.definition?.rules ?? existing.rules ?? [],
          toleranceMm: patch.toleranceMm ?? existing.definition?.toleranceMm ?? 1.0,
          matchCase: patch.matchCase ?? existing.definition?.matchCase ?? false,
          scopeKeys: patch.scopeKeys ?? existing.definition?.scopeKeys ?? null,
          filterText: patch.filterText ?? existing.definition?.filterText ?? "",
        },
      );
      nextPatch.definition = def;
      nextPatch.schemaVersion = SAVED_SET_SCHEMA_VERSION;
    } else if (existing.kind === "selection" && (Array.isArray(patch.elementKeys) || Array.isArray(patch.members))) {
      const members = Array.isArray(patch.members)
        ? patch.members
        : serializeSelectionSetMembers(patch.elementKeys, buildRecordsByKeyMap(false)).members;
      nextPatch.definition = { schemaVersion: SAVED_SET_SCHEMA_VERSION, members };
      nextPatch.schemaVersion = SAVED_SET_SCHEMA_VERSION;
    }

    const epoch = setsEpoch;
    const updated = await setsRepo.update(setId, existing.revision || 1, nextPatch);
    if (epoch !== setsEpoch) return updated;
    const hydrated =
      updated.kind === "search"
        ? {
            ...updated,
            rules: updated.definition?.rules || [],
            toleranceMm: updated.definition?.toleranceMm ?? 1.0,
            matchCase: Boolean(updated.definition?.matchCase),
            filterText: updated.definition?.filterText || "",
          }
        : {
            ...updated,
            ...(Array.isArray(patch.elementKeys) ? { elementKeys: Array.from(new Set(patch.elementKeys)) } : {}),
          };
    savedSets = savedSets.map((s) => (s.id === setId ? hydrated : s));
    emitChange();
    return hydrated;
  }

  async function renameSavedSet(setId, nextName) {
    return updateSavedSet(setId, { name: nextName });
  }

  async function duplicateSavedSet(setId, copyName = "") {
    const existing = savedSets.find((s) => s.id === setId);
    if (!existing) throw new Error("Saved set not found.");
    const name = String(copyName || "").trim() || `${existing.name} (Copy)`;
    if (existing.kind === "search") {
      return Promise.resolve(
        saveSearchSet({
          name,
          rules: existing.definition?.rules || existing.rules || [],
          toleranceMm: existing.definition?.toleranceMm ?? existing.toleranceMm ?? 1.0,
          matchCase: Boolean(existing.definition?.matchCase ?? existing.matchCase),
          scopeKeys: existing.definition?.scopeKeys ?? null,
          filterText: existing.definition?.filterText ?? existing.filterText ?? "",
        }),
      );
    }
    return Promise.resolve(
      saveSelectionSet({
        name,
        members: existing.definition?.members || null,
        elementKeys: existing.elementKeys || [],
      }),
    );
  }

  function deleteSavedSet(setId) {
    const existing = savedSets.find((s) => s.id === setId);
    if (!existing) return false;
    if (!setsRepo?.durable) {
      void setsRepo.remove(setId, existing.revision || 1).catch(() => {});
      savedSets = savedSets.filter((s) => s.id !== setId);
      emitChange();
      return true;
    }
    const epoch = setsEpoch;
    return setsRepo.remove(setId, existing.revision || 1).then(() => {
      if (epoch !== setsEpoch) return true;
      savedSets = savedSets.filter((s) => s.id !== setId);
      emitChange();
      return true;
    });
  }

  function resolveSavedSet(setId, { visibleOnly = true, modelMapping = null } = {}) {
    const setDef = savedSets.find((s) => s.id === setId);
    if (!setDef) return { keys: [], unresolvedMembers: [], ambiguousModels: [] };
    const records = getRecords({ visibleOnly });
    if (setDef.kind === "search") {
      const def = setDef.definition || setDef;
      const matched = evaluateFindItemsQuery({
        records: queryProjection?.(records, def.rules || []) ?? records,
        scopeKeys: def.scopeKeys ?? null,
        rules: def.rules || [],
        toleranceMm: def.toleranceMm ?? 1.0,
        matchCase: Boolean(def.matchCase),
        filterText: def.filterText || "",
      });
      return { keys: matched.map((r) => r.key), unresolvedMembers: [], ambiguousModels: [] };
    }
    if (Array.isArray(setDef.definition?.members)) {
      const res = resolveSelectionSetMembers(setDef.definition.members, records, { modelMapping });
      return {
        keys: res.resolvedKeys,
        unresolvedMembers: res.unresolvedMembers,
        ambiguousModels: res.ambiguousModels,
      };
    }
    const valid = new Set(records.map((r) => r.key));
    return {
      keys: (setDef.elementKeys || []).filter((k) => valid.has(k)),
      unresolvedMembers: [],
      ambiguousModels: [],
    };
  }

  function getCascadingFilterResult({ freeText = "", rows = [], maxOptions = 250, visibleOnly = true, isItemVisible } = {}) {
    // Item visibility may change independently of the property index revision.
    const base = queryProjection ? getRecords({ visibleOnly }) : null;
    const projected = base && queryProjection(base, rows);
    if ((visibleOnly && isItemVisible) || projected !== base) {
      let records = projected || getRecords({ visibleOnly });
      if (visibleOnly && isItemVisible) records = records.filter(r => isItemVisible(r.modelId, Number(r.localId)));
      return { ...evaluateCascadingFilter({ records, freeText, rows, maxOptions }), revision: indexRevision };
    }
    const cacheKey = JSON.stringify({ freeText, rows, maxOptions, visibleOnly });
    if (cascadingCacheRev === indexRevision && cascadingCache.has(cacheKey)) {
      return cascadingCache.get(cacheKey);
    }
    if (cascadingCacheRev !== indexRevision) {
      cascadingCacheRev = indexRevision;
      cascadingCache.clear();
    }
    const res = evaluateCascadingFilter({
      records: base || getRecords({ visibleOnly }),
      freeText,
      rows,
      maxOptions,
    });
    if (cascadingCache.size > 40) cascadingCache.clear();
    cascadingCache.set(cacheKey, res);
    return { ...res, revision: indexRevision };
  }

  function ingestSyntheticRecords(modelId, modelName, records = [], { visible = true } = {}) {
    const recMap = new Map();
    for (const r of records) {
      recMap.set(Number(r.localId), {
        ...r,
        key: r.key || makeElementKey(modelId, r.localId),
      });
    }
    modelsMap.set(String(modelId), {
      modelId: String(modelId),
      modelName: String(modelName || modelId),
      model: null,
      visible,
      status: "ready",
      indexedCount: recMap.size,
      totalCount: recMap.size,
      records: recMap,
      generation: ++generationCounter,
    });
    emitChange();
  }

  function onChange(cb) {
    if (typeof cb !== "function") return () => {};
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  function dispose() {
    modelsMap.clear();
    listeners.clear();
  }

  // Subscribe to FragmentsManager list events if available so streamed .fragbundle chunks auto-index
  const liveList = resolveLiveFragmentsList();
  if (liveList?.onItemSet?.add) {
    liveList.onItemSet.add(({ key, value }) => {
      if (value) void indexModel(value, { modelId: key });
    });
  }
  if (liveList?.onItemDeleted?.add) {
    liveList.onItemDeleted.add((deletedKey) => {
      const id = typeof deletedKey === "object" ? deletedKey?.key : deletedKey;
      if (id) removeModel(id);
    });
  }

  function getCustomTree(query = {}) {
    const key = JSON.stringify({
      rules: Array.isArray(query?.rules) ? query.rules : [],
      groupBy: Array.isArray(query?.groupBy) ? query.groupBy : [],
      filterText: String(query?.filterText ?? ""),
    });
    if (customTreeCacheRev === indexRevision && customTreeCache.has(key)) {
      return customTreeCache.get(key);
    }
    const status = getStatus();
    const visibleRecords = getRecords({ visibleOnly: true });
    const res = buildCustomTree(visibleRecords, query, {
      revision: indexRevision,
      indexing: Boolean(status.indexing),
    });
    if (customTreeCache.size >= 16) {
      const firstKey = customTreeCache.keys().next().value;
      if (firstKey !== undefined) customTreeCache.delete(firstKey);
    }
    customTreeCacheRev = indexRevision;
    customTreeCache.set(key, res);
    return res;
  }

  function getCustomFieldSuggestions(opts = {}) {
    return suggestCustomFieldValues(getRecords({ visibleOnly: true }), opts);
  }

  function getCustomFieldCatalog({ visibleOnly = true } = {}) {
    if (visibleOnly && customCatalogCacheRev === indexRevision && customCatalogCache) {
      return customCatalogCache;
    }
    const catalog = buildCustomFieldCatalog(getRecords({ visibleOnly }));
    if (visibleOnly) {
      customCatalogCacheRev = indexRevision;
      customCatalogCache = catalog;
    }
    return catalog;
  }

  function getParentElementChain(modelId, localId) {
    const entry = modelsMap.get(String(modelId));
    const pMap = entry?.parentElementById;
    if (!pMap || pMap.size === 0) return [];
    const chain = [];
    const visited = new Set([Number(localId)]);
    let cur = pMap.get(Number(localId));
    while (cur !== undefined && cur !== null && !visited.has(cur) && chain.length < 4) {
      visited.add(cur);
      chain.push(cur);
      cur = pMap.get(cur);
    }
    return chain;
  }

  function getRevision() {
    return indexRevision;
  }

  return {
    indexModel,
    removeModel,
    setModelVisibility,
    setModelDisplayName,
    setQueryProjection,
    setOverlayPropertiesProvider,
    refreshOverlayProperties,
    syncFromFragments,
    getRecords,
    getRecord,
    getRecordByKey,
    getParentElementChain,
    getStatus,
    getRevision,
    getTree,
    getCustomTree,
    getCustomFieldSuggestions,
    getCustomFieldCatalog,
    getPropertyCatalog,
    findItems,
    getSelectSamePresets,
    getSavedSets,
    getSetsRepositoryInfo,
    setSetsRepository,
    refreshSavedSets,
    saveSearchSet,
    saveSelectionSet,
    updateSavedSet,
    renameSavedSet,
    duplicateSavedSet,
    deleteSavedSet,
    resolveSavedSet,
    getCascadingFilterResult,
    ingestSyntheticRecords,
    onChange,
    dispose,
  };
}
