// packages/viewer-core/src/saved-sets-repository.js
// Pure contract, versioned serialization, stable GlobalId + source-model identity
// resolution, in-memory repository, and read-only legacy localStorage preview.
// Zero DOM writes, zero network calls.

export const SAVED_SET_SCHEMA_VERSION = 1;
export const LEGACY_SAVED_SETS_KEY = "covillaf:navisworksSavedSets:v1";

function generateUuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function normalizeSourceModelKey(modelNameOrId) {
  return String(modelNameOrId || "").trim();
}

/**
 * Serializes runtime `modelId:localId` selection keys into durable, stable
 * `{ sourceModelKey, globalId }` entries. Preserves distinct source models even
 * when two loaded IFCs share identical GlobalIds (e.g. original vs edited file).
 */
export function serializeSelectionSetMembers(keys = [], recordsByKey = new Map()) {
  const seen = new Set();
  const members = [];
  const skipped = [];

  for (const rawKey of keys) {
    const key = String(rawKey || "");
    const rec = recordsByKey instanceof Map ? recordsByKey.get(key) : recordsByKey?.[key];
    if (!rec) {
      skipped.push({ key, reason: "missing-record" });
      continue;
    }
    const sourceModelKey = normalizeSourceModelKey(rec.modelName || rec.modelId);
    const globalId = String(rec.globalId || "").trim();
    if (!sourceModelKey || !globalId) {
      skipped.push({ key, reason: !globalId ? "missing-global-id" : "missing-model-key" });
      continue;
    }
    const dedupeKey = `${sourceModelKey}\u0000${globalId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    members.push({
      sourceModelKey,
      globalId,
      ...(rec.name ? { label: String(rec.name) } : {}),
    });
  }

  return {
    schemaVersion: SAVED_SET_SCHEMA_VERSION,
    members,
    skipped,
  };
}

/**
 * Resolves durable `{ sourceModelKey, globalId }` selection-set members against
 * currently loaded visible eligible records.
 *
 * Rules:
 * - Never guesses when multiple loaded models match or when `sourceModelKey` is missing.
 * - Keeps duplicate GlobalIds in separate files strictly distinct.
 * - Reports `unresolvedMembers` and `ambiguousModels` explicitly.
 */
export function resolveSelectionSetMembers(members = [], visibleRecords = [], { modelMapping = null } = {}) {
  const byModelAndGuid = new Map(); // sourceModelKey -> Map<globalId, record[]>
  const loadedModelKeys = new Set();

  for (const rec of visibleRecords) {
    if (!rec) continue;
    const mKey = normalizeSourceModelKey(rec.modelName || rec.modelId);
    const guid = String(rec.globalId || "").trim();
    if (!mKey) continue;
    loadedModelKeys.add(mKey);
    if (!guid) continue;
    if (!byModelAndGuid.has(mKey)) byModelAndGuid.set(mKey, new Map());
    const guidMap = byModelAndGuid.get(mKey);
    if (!guidMap.has(guid)) guidMap.set(guid, []);
    guidMap.get(guid).push(rec);
  }

  const resolvedKeys = [];
  const resolvedSet = new Set();
  const unresolvedMembers = [];
  const ambiguousModels = new Set();

  for (const member of members || []) {
    const rawSource = normalizeSourceModelKey(member?.sourceModelKey);
    const guid = String(member?.globalId || "").trim();
    if (!guid) {
      unresolvedMembers.push({ member, reason: "missing-global-id" });
      continue;
    }

    const mappedModel =
      modelMapping && rawSource && typeof modelMapping[rawSource] === "string"
        ? normalizeSourceModelKey(modelMapping[rawSource])
        : rawSource;

    if (!mappedModel) {
      ambiguousModels.add("");
      unresolvedMembers.push({ member, reason: "missing-model-identity" });
      continue;
    }

    const guidMap = byModelAndGuid.get(mappedModel);
    if (!guidMap) {
      unresolvedMembers.push({
        member,
        reason: loadedModelKeys.size > 0 ? "model-not-loaded" : "no-models-loaded",
      });
      continue;
    }

    const hits = guidMap.get(guid) || [];
    if (hits.length === 0) {
      unresolvedMembers.push({ member, reason: "global-id-not-found" });
      continue;
    }
    if (hits.length > 1) {
      ambiguousModels.add(mappedModel);
      unresolvedMembers.push({ member, reason: "ambiguous-duplicate-global-id" });
      continue;
    }

    const recKey = hits[0].key;
    if (!resolvedSet.has(recKey)) {
      resolvedSet.add(recKey);
      resolvedKeys.push(recKey);
    }
  }

  return {
    resolvedKeys,
    unresolvedMembers,
    ambiguousModels: Array.from(ambiguousModels),
  };
}

/**
 * Normalizes and validates a versioned Search Set definition so ordered rules
 * preserve namespace, origin, category, property, condition, value, unit, op,
 * matchCase, toleranceMm, scopeKeys, and free-text filter.
 */
export function normalizeSearchSetDefinition(raw = {}) {
  const rules = Array.isArray(raw?.rules)
    ? raw.rules
        .filter((r) => r && (r.category || r.property))
        .map((r, idx) => ({
          op: idx === 0 ? "AND" : r.op === "OR" ? "OR" : "AND",
          ...(r.namespace ? { namespace: String(r.namespace) } : {}),
          ...(r.origin ? { origin: String(r.origin) } : {}),
          category: String(r.category || ""),
          property: String(r.property || ""),
          condition: String(r.condition || "="),
          value: r.value === undefined || r.value === null ? "" : String(r.value),
          ...(r.unit ? { unit: String(r.unit) } : {}),
        }))
    : [];

  return {
    schemaVersion: Number(raw?.schemaVersion) || SAVED_SET_SCHEMA_VERSION,
    rules,
    matchCase: Boolean(raw?.matchCase),
    toleranceMm: Number.isFinite(Number(raw?.toleranceMm)) ? Number(raw.toleranceMm) : 1.0,
    scopeKeys: Array.isArray(raw?.scopeKeys) ? raw.scopeKeys.map(String) : null,
    filterText: String(raw?.filterText || ""),
  };
}

/**
 * Creates a strictly in-memory saved sets repository (used for anonymous sessions
 * or before Supabase sign-in). Never touches localStorage/sessionStorage/IndexedDB.
 */
export function createInMemorySetsRepository() {
  const sets = new Map(); // id -> set

  return {
    durable: false,
    async list() {
      return Array.from(sets.values()).map((s) => ({ ...s }));
    },
    async get(id) {
      const s = sets.get(String(id));
      return s ? { ...s } : null;
    },
    async create(set) {
      const id = String(set?.id || "").trim() || generateUuid();
      const name = String(set?.name || "").trim();
      const lower = name.toLowerCase();
      for (const existing of sets.values()) {
        if (existing.id === id) return { ...existing };
        if (existing.name.trim().toLowerCase() === lower) {
          const err = new Error(`A set named "${name}" already exists.`);
          err.code = "DUPLICATE_NAME";
          throw err;
        }
      }
      const now = new Date().toISOString();
      const record = {
        id,
        name,
        kind: set?.kind === "search" ? "search" : "selection",
        schemaVersion: Number(set?.schemaVersion) || SAVED_SET_SCHEMA_VERSION,
        definition: set?.definition && typeof set.definition === "object" ? set.definition : {},
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      sets.set(id, record);
      return { ...record };
    },
    async update(id, expectedRevision, patch) {
      const existing = sets.get(String(id));
      if (!existing || existing.revision !== Number(expectedRevision)) {
        const err = new Error("Revision conflict: set was modified elsewhere.");
        err.code = "REVISION_CONFLICT";
        throw err;
      }
      const nextName = patch?.name !== undefined ? String(patch.name).trim() : existing.name;
      const lower = nextName.toLowerCase();
      for (const other of sets.values()) {
        if (other.id !== existing.id && other.name.trim().toLowerCase() === lower) {
          const err = new Error(`A set named "${nextName}" already exists.`);
          err.code = "DUPLICATE_NAME";
          throw err;
        }
      }
      const updated = {
        ...existing,
        name: nextName,
        definition: patch?.definition !== undefined ? patch.definition : existing.definition,
        schemaVersion: patch?.schemaVersion !== undefined ? Number(patch.schemaVersion) : existing.schemaVersion,
        revision: existing.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      sets.set(updated.id, updated);
      return { ...updated };
    },
    async remove(id, expectedRevision) {
      const existing = sets.get(String(id));
      if (!existing) {
        const err = new Error("Set not found.");
        err.code = "REVISION_CONFLICT";
        throw err;
      }
      if (expectedRevision !== undefined && existing.revision !== Number(expectedRevision)) {
        const err = new Error("Revision conflict: set was modified elsewhere.");
        err.code = "REVISION_CONFLICT";
        throw err;
      }
      sets.delete(String(id));
      return { deletedId: String(id) };
    },
    clear() {
      sets.clear();
    },
  };
}

/**
 * Strictly READ-ONLY inspection of legacy `covillaf:navisworksSavedSets:v1` entries
 * for one-time user-confirmed migration to Supabase. Never writes or deletes.
 */
export function readLegacyLocalStorageSets(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (!storage || typeof storage.getItem !== "function") return [];
  try {
    const raw = storage.getItem(LEGACY_SAVED_SETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === "object" && typeof item.name === "string")
      .map((item) => ({
        legacyId: String(item.id || ""),
        name: String(item.name).trim(),
        kind: item.kind === "search" ? "search" : "selection",
        query: item.query || null,
        keys: Array.isArray(item.keys) ? item.keys.map(String) : [],
        createdAt: item.createdAt || "",
      }));
  } catch {
    return [];
  }
}

/**
 * Explicit user-confirmed removal of legacy `covillaf:navisworksSavedSets:v1`
 * ONLY after migration readback has been verified.
 */
export function removeLegacyLocalStorageSets(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (!storage || typeof storage.removeItem !== "function") return false;
  try {
    storage.removeItem(LEGACY_SAVED_SETS_KEY);
    return true;
  } catch {
    return false;
  }
}
