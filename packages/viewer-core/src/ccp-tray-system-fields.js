// packages/viewer-core/src/ccp-tray-system-fields.js
// Single source of truth for canonical CCP_TRAY_SYSTEM property identities and
// legacy read-only alias normalization.
// Normalize ONLY within CCP_TRAY_SYSTEM. Never expose legacy aliases as separate fields.
// Zero DOM / Three.js dependencies.

export const CCP_TRAY_SYSTEM_PSET = "CCP_TRAY_SYSTEM";

export const CCP_TRAY_CANONICAL_FIELDS = Object.freeze([
  Object.freeze({ canonical: "CCP_Tag_Unico", recordKey: "elementTag", aliases: Object.freeze(["ElementTag", "UNIQUE TAG", "Unique Tag"]) }),
  Object.freeze({ canonical: "SystemTag", recordKey: "systemTag", aliases: Object.freeze(["SYSTEM TAG"]) }),
  Object.freeze({ canonical: "Plano", recordKey: "plano", aliases: Object.freeze(["PLANO"]) }),
  Object.freeze({ canonical: "Rev", recordKey: "rev", aliases: Object.freeze(["REV", "Revision"]) }),
  Object.freeze({ canonical: "SubTipo", recordKey: "subTipo", aliases: Object.freeze(["SUB_TIPO"]) }),
  Object.freeze({ canonical: "EscAcc", recordKey: "escAcc", aliases: Object.freeze(["ESC/ACC", "ESC_ACC"]) }),
  Object.freeze({ canonical: "Tension", recordKey: "tension", aliases: Object.freeze(["TENSION"]) }),
  Object.freeze({ canonical: "TipoMaterial", recordKey: "tipoMaterial", aliases: Object.freeze(["TIPO DE MATERIAL", "TIPO_MATERIAL"]) }),
]);

const ALIAS_TO_CANONICAL = new Map();
const CANONICAL_SET = new Set();

for (const def of CCP_TRAY_CANONICAL_FIELDS) {
  CANONICAL_SET.add(def.canonical);
  ALIAS_TO_CANONICAL.set(def.canonical.toLowerCase(), def.canonical);
  for (const alias of def.aliases) {
    ALIAS_TO_CANONICAL.set(alias.toLowerCase(), def.canonical);
  }
}

/**
 * Normalizes a property name strictly within `CCP_TRAY_SYSTEM` to its canonical
 * key. Non-alias names (such as `ComponentId`, `SequenceNumber`, `OriginalIfcTag`)
 * are returned trimmed unchanged.
 */
export function normalizeCcpTrayPropertyName(name = "") {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return "";
  return ALIAS_TO_CANONICAL.get(trimmed.toLowerCase()) || trimmed;
}

export function isCcpTrayCanonicalProperty(name = "") {
  return CANONICAL_SET.has(normalizeCcpTrayPropertyName(name));
}

/**
 * Normalizes a raw `CCP_TRAY_SYSTEM` property bag according to precedence:
 *   1. Explicit canonical property (even when explicitly empty `""`!)
 *   2. Legacy alias ONLY when the canonical property is absent
 * Also reports conflicting non-empty stored aliases for the same canonical field.
 * Keeps `ComponentId` completely independent of `CCP_Tag_Unico`.
 */
export function normalizeCcpTraySystemBag(rawBag = {}) {
  const values = {};
  const conflicts = [];
  if (!rawBag || typeof rawBag !== "object") {
    return { values, conflicts };
  }

  const canonicalPresent = new Set();
  const seenNonEmptyByCanonical = new Map(); // canonical -> { sourceName, value }

  // Pass 1: exact canonical keys first (including explicit empty clears!)
  for (const [rawKey, rawVal] of Object.entries(rawBag)) {
    const trimmedKey = String(rawKey ?? "").trim();
    if (!trimmedKey) continue;
    const canonical = normalizeCcpTrayPropertyName(trimmedKey);
    const valStr = rawVal === null || rawVal === undefined ? "" : String(rawVal).trim();

    if (trimmedKey.toLowerCase() === canonical.toLowerCase()) {
      canonicalPresent.add(canonical);
      values[canonical] = valStr;
      if (valStr) {
        seenNonEmptyByCanonical.set(canonical, { sourceName: trimmedKey, value: valStr });
      }
    }
  }

  // Pass 2: legacy aliases only when canonical is absent; detect conflicting non-empty values
  for (const [rawKey, rawVal] of Object.entries(rawBag)) {
    const trimmedKey = String(rawKey ?? "").trim();
    if (!trimmedKey) continue;
    const canonical = normalizeCcpTrayPropertyName(trimmedKey);
    if (trimmedKey.toLowerCase() === canonical.toLowerCase()) continue;

    const valStr = rawVal === null || rawVal === undefined ? "" : String(rawVal).trim();
    if (valStr) {
      const existing = seenNonEmptyByCanonical.get(canonical);
      if (existing && existing.value !== valStr) {
        conflicts.push({
          canonical,
          canonicalValue: existing.value,
          canonicalSource: existing.sourceName,
          aliasName: trimmedKey,
          aliasValue: valStr,
        });
      } else if (!existing) {
        seenNonEmptyByCanonical.set(canonical, { sourceName: trimmedKey, value: valStr });
      }
    }

    if (!canonicalPresent.has(canonical) && !(canonical in values)) {
      values[canonical] = valStr;
    }
  }

  return { values, conflicts };
}
