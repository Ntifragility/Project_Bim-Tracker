// packages/viewer-core/src/native-property-resolver.js
// Centralized origin-aware IFC property ingestion and structured field resolver
// (namespace, origin, category, property). Zero DOM / Three.js dependencies.

import {
  CCP_TRAY_SYSTEM_PSET,
  normalizeCcpTrayPropertyName,
  normalizeCcpTraySystemBag,
} from "./ccp-tray-system-fields.js";

const NORMALIZED_DIM_PROPS = new Set(["width", "height", "length", "diameter"]);

const IFC_LENGTH_TYPES = new Set([
  "IFCLENGTHMEASURE",
  "IFCPOSITIVELENGTHMEASURE",
  "IFCNONNEGATIVELENGTHMEASURE",
  "QUANTITY_LENGTH",
]);

const IFC_ANGLE_TYPES = new Set([
  "IFCPLANEANGLEMEASURE",
  "IFCPOSITIVEPLANEANGLEMEASURE",
]);

const IFC_VOLUME_TYPES = new Set([
  "IFCVOLUMEMEASURE",
  "QUANTITY_VOLUME",
]);

const IFC_AREA_TYPES = new Set([
  "IFCAREAMEASURE",
  "QUANTITY_AREA",
]);

const IFC_NUMERIC_TYPES = new Set([
  "IFCREAL",
  "IFCINTEGER",
  "IFCNUMERICMEASURE",
  "IFCCOUNTMEASURE",
  "IFCMASSMEASURE",
  "QUANTITY_COUNT",
  "QUANTITY_WEIGHT",
]);

const EXPLICIT_LENGTH_UNIT_RE = /^\s*([+-]?\d+(?:[.,]\d+)?)\s*(mm|millimet(?:er|re)s?|cm|centimet(?:er|re)s?|m|met(?:er|re)s?|in|inch|inches|ft|feet)\s*$/i;

export function unwrapTypedIfcValue(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "value" in raw) {
    return {
      value: raw.value,
      ifcType: String(raw.type || "").trim().toUpperCase(),
    };
  }
  return { value: raw, ifcType: "" };
}

function extractUnitString(unitNode) {
  if (!unitNode || typeof unitNode !== "object") return "";
  const prefix = String(unwrapTypedIfcValue(unitNode.Prefix).value || "").trim();
  const name = String(unwrapTypedIfcValue(unitNode.Name).value || unwrapTypedIfcValue(unitNode.UnitType).value || "").trim();
  if (!prefix && !name) return "";
  return prefix ? `${prefix}_${name}` : name;
}

function parseExplicitLengthToMm(raw, ifcType, unitStr, projectLengthUnit = "") {
  if (raw === null || raw === undefined || typeof raw === "boolean") return null;
  if (typeof raw === "string") {
    const m = EXPLICIT_LENGTH_UNIT_RE.exec(raw);
    if (m) {
      const num = Number(m[1].replace(",", "."));
      if (!Number.isFinite(num)) return null;
      const u = m[2].toLowerCase();
      if (u.startsWith("mm") || u.startsWith("millimet")) return num;
      if (u.startsWith("cm") || u.startsWith("centimet")) return num * 10;
      if (u === "m" || u.startsWith("met")) return num * 1000;
      if (u === "in" || u.startsWith("inch")) return num * 25.4;
      if (u === "ft" || u === "feet") return num * 304.8;
    }
    if (!IFC_LENGTH_TYPES.has(ifcType)) return null;
  }

  if (!IFC_LENGTH_TYPES.has(ifcType)) return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim().replace(",", "."));
  if (!Number.isFinite(n)) return null;

  const uUpper = String(unitStr || projectLengthUnit || "").toUpperCase();
  if (uUpper.includes("MILLI")) return n;
  if (uUpper.includes("CENTI")) return n * 10;
  if (uUpper.includes("INCH")) return n * 25.4;
  if (uUpper.includes("FOOT") || uUpper.includes("FEET")) return n * 304.8;
  if (uUpper.includes("METRE") || uUpper.includes("METER")) return n * 1000;

  // Standard IFC length measures without explicit unit node: < 10 in metre-based models -> m * 1000
  if (Math.abs(n) > 0 && Math.abs(n) < 10) return n * 1000;
  return n;
}

/**
 * Parses a user-entered length filter value into millimetres, allowing 0 and signed offsets.
 * Bare numbers default to mm.
 */
export function parseNativeLengthFilterToMm(raw) {
  if (raw === null || raw === undefined || typeof raw === "boolean") return null;
  const text = String(raw).trim();
  if (!text) return null;
  const explicit = EXPLICIT_LENGTH_UNIT_RE.exec(text);
  if (explicit) {
    const num = Number(explicit[1].replace(",", "."));
    if (!Number.isFinite(num)) return null;
    const u = explicit[2].toLowerCase();
    if (u.startsWith("mm") || u.startsWith("millimet")) return num;
    if (u.startsWith("cm") || u.startsWith("centimet")) return num * 10;
    if (u === "m" || u.startsWith("met")) return num * 1000;
    if (u === "in" || u.startsWith("inch")) return num * 25.4;
    if (u === "ft" || u === "feet") return num * 304.8;
  }
  const bare = /^[+-]?\d+(?:[.,]\d+)?$/.exec(text);
  if (bare) {
    const num = Number(text.replace(",", "."));
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/**
 * Parses a user-entered numeric filter value for angle, volume, area, or generic number
 * without applying length unit conversions.
 */
export function parseTypedNumericFilter(raw, kind) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  let cleaned = text;
  if (kind === "angle") {
    cleaned = text.replace(/\s*(?:°|deg|degrees?)\s*$/i, "");
  } else if (kind === "volume") {
    cleaned = text.replace(/\s*(?:m³|m3|cubic\s*met(?:er|re)s?)\s*$/i, "");
  } else if (kind === "area") {
    cleaned = text.replace(/\s*(?:m²|m2|sq\.?\s*m)\s*$/i, "");
  }
  if (!/^[+-]?\d+(?:[.,]\d+)?(?:e[+-]?\d+)?$/i.test(cleaned)) return null;
  const n = Number(cleaned.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function cleanFloatJitter(n) {
  const r = Math.round(n * 1e6) / 1e6;
  return Math.abs(n - r) < 1e-6 ? r : n;
}

function classifyAndFormatValues(rawList, ifcType, unitStr, projectLengthUnit = "") {
  const populated = [];
  for (const item of rawList) {
    if (item === null || item === undefined) continue;
    if (typeof item === "string" && item.trim() === "") continue;
    populated.push(item);
  }
  if (populated.length === 0) {
    return { isBlank: true, kind: "text", values: [] };
  }

  const upperType = String(ifcType || "").toUpperCase();
  const values = [];

  for (const val of populated) {
    if (typeof val === "boolean" || upperType === "IFCBOOLEAN" || upperType === "IFCLOGICAL" || val === ".T." || val === ".F.") {
      const b = val === true || val === ".T." || String(val).toLowerCase() === "true";
      values.push({
        raw: b,
        display: typeof val === "boolean" ? String(val) : b ? "true" : "false",
        kind: "boolean",
        lengthMm: null,
        numericValue: null,
      });
      continue;
    }

    const lengthMm = parseExplicitLengthToMm(val, upperType, unitStr, projectLengthUnit);
    if (lengthMm !== null) {
      const rounded = Math.round(lengthMm * 100) / 100;
      const display = typeof val === "string" && val.trim() ? val.trim() : `${Number.isInteger(rounded) ? rounded : Number(rounded.toFixed(1))} mm`;
      values.push({
        raw: val,
        display,
        kind: "length",
        lengthMm,
        numericValue: lengthMm,
      });
      continue;
    }

    if (IFC_ANGLE_TYPES.has(upperType)) {
      const nRaw = typeof val === "number" ? val : Number(String(val).replace(/[^\d.,+-]/g, "").replace(",", "."));
      const n = Number.isFinite(nRaw) ? cleanFloatJitter(nRaw) : null;
      values.push({
        raw: val,
        display: typeof val === "string" ? val.trim() : n !== null ? `${n}°` : String(val),
        kind: "angle",
        lengthMm: null,
        numericValue: n,
      });
      continue;
    }

    if (IFC_VOLUME_TYPES.has(upperType)) {
      const nRaw = typeof val === "number" ? val : Number(String(val).replace(/[^\d.,+-]/g, "").replace(",", "."));
      const n = Number.isFinite(nRaw) ? cleanFloatJitter(nRaw) : null;
      values.push({
        raw: val,
        display: typeof val === "string" ? val.trim() : n !== null ? `${n} m³` : String(val),
        kind: "volume",
        lengthMm: null,
        numericValue: n,
      });
      continue;
    }

    if (IFC_AREA_TYPES.has(upperType)) {
      const nRaw = typeof val === "number" ? val : Number(String(val).replace(/[^\d.,+-]/g, "").replace(",", "."));
      const n = Number.isFinite(nRaw) ? cleanFloatJitter(nRaw) : null;
      values.push({
        raw: val,
        display: typeof val === "string" ? val.trim() : n !== null ? `${n} m²` : String(val),
        kind: "area",
        lengthMm: null,
        numericValue: n,
      });
      continue;
    }

    if (IFC_NUMERIC_TYPES.has(upperType) || typeof val === "number") {
      const n = typeof val === "number" ? val : Number(String(val).trim().replace(",", "."));
      if (Number.isFinite(n)) {
        values.push({
          raw: val,
          display: String(val).trim(),
          kind: "number",
          lengthMm: null,
          numericValue: n,
        });
        continue;
      }
    }

    // Preserve exact text (including leading zeros like "009" and composite dimensions like "900x100")
    const str = String(val).trim();
    values.push({
      raw: str,
      display: str,
      kind: "text",
      lengthMm: null,
      numericValue: null,
    });
  }

  const primaryKind = values[0]?.kind || "text";
  return { isBlank: false, kind: primaryKind, values };
}

function extractMemberValues(member) {
  if (Array.isArray(member.ListValues)) {
    const list = [];
    let t = "";
    for (const item of member.ListValues) {
      const u = unwrapTypedIfcValue(item);
      if (!t && u.ifcType) t = u.ifcType;
      list.push(u.value);
    }
    return { rawList: list, ifcType: t || "IFCLIST" };
  }
  if (Array.isArray(member.EnumerationValues)) {
    const list = [];
    let t = "";
    for (const item of member.EnumerationValues) {
      const u = unwrapTypedIfcValue(item);
      if (!t && u.ifcType) t = u.ifcType;
      list.push(u.value);
    }
    return { rawList: list, ifcType: t || "IFCENUMERATION" };
  }
  if (member.NominalValue !== undefined) {
    const u = unwrapTypedIfcValue(member.NominalValue);
    return { rawList: Array.isArray(u.value) ? u.value : [u.value], ifcType: u.ifcType };
  }
  if (member.LengthValue !== undefined) {
    const u = unwrapTypedIfcValue(member.LengthValue);
    return { rawList: [u.value], ifcType: u.ifcType || "QUANTITY_LENGTH" };
  }
  if (member.AreaValue !== undefined) {
    const u = unwrapTypedIfcValue(member.AreaValue);
    return { rawList: [u.value], ifcType: u.ifcType || "QUANTITY_AREA" };
  }
  if (member.VolumeValue !== undefined) {
    const u = unwrapTypedIfcValue(member.VolumeValue);
    return { rawList: [u.value], ifcType: u.ifcType || "QUANTITY_VOLUME" };
  }
  if (member.CountValue !== undefined) {
    const u = unwrapTypedIfcValue(member.CountValue);
    return { rawList: [u.value], ifcType: u.ifcType || "QUANTITY_COUNT" };
  }
  if (member.WeightValue !== undefined) {
    const u = unwrapTypedIfcValue(member.WeightValue);
    return { rawList: [u.value], ifcType: u.ifcType || "QUANTITY_WEIGHT" };
  }
  if (member.UpperBoundValue !== undefined || member.LowerBoundValue !== undefined || member.SetPointValue !== undefined) {
    const bounds = [member.LowerBoundValue, member.SetPointValue, member.UpperBoundValue]
      .filter((x) => x !== undefined)
      .map((x) => unwrapTypedIfcValue(x));
    return {
      rawList: bounds.map((b) => b.value),
      ifcType: bounds.find((b) => b.ifcType)?.ifcType || "IFCBOUNDEDVALUE",
    };
  }
  // Never substitute Description for a missing measurement
  return { rawList: [], ifcType: "" };
}

function detectNodeOrigin(node, currentOrigin) {
  const cat = String(unwrapTypedIfcValue(node?._category ?? node?.category).value || "").trim().toUpperCase();
  if (cat && (cat.endsWith("TYPE") || cat.endsWith("STYLE"))) {
    return "type";
  }
  return currentOrigin;
}

const SKIP_RELATION_KEYS = new Set([
  "HasProperties",
  "Quantities",
  "RelatedObjects",
  "Types",
  "ObjectTypeOf",
  "ContainedInStructure",
]);

/**
 * Collects origin-aware native IFC property & quantity entries from a raw `getItemsData` payload.
 */
export function collectOriginAwareNativeProperties(rawItem = {}, { projectLengthUnit = "" } = {}) {
  const entries = [];
  const dedup = new Set();

  // A property set can itself have IsDefinedBy relations. Those belong to
  // the set, not the element. Accept flattened and relationship-wrapped
  // occurrence sets, independent of traversal order or tag presence.
  const directSets = new Set();
  for (const group of [rawItem?.IsDefinedBy, rawItem?.HasPropertySets]) {
    for (const link of [group].flat()) {
      if (!link) continue;
      for (const set of [link.RelatingPropertyDefinition ?? link].flat()) directSets.add(set);
    }
  }

  function walk(node, origin, visited) {
    if (!node || typeof node !== "object" || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, origin, visited);
      return;
    }

    const effectiveOrigin = detectNodeOrigin(node, origin);
    const isQuantity = Array.isArray(node.Quantities);
    const propsList = Array.isArray(node.HasProperties)
      ? node.HasProperties
      : isQuantity
        ? node.Quantities
        : null;

    if (propsList) {
      const psetName = String(
        unwrapTypedIfcValue(node.Name).value || (isQuantity ? "Quantities" : "Property Set"),
      ).trim();
      const psetSourceId = Number(unwrapTypedIfcValue(node._localId).value) || null;

      const engineering = psetName.toUpperCase() === CCP_TRAY_SYSTEM_PSET;
      if (psetName && (!engineering || (effectiveOrigin === "instance" && directSets.has(node)))) {
        for (const member of propsList) {
          if (!member || typeof member !== "object") continue;
          const propertyName = String(unwrapTypedIfcValue(member.Name).value ?? "").trim();
          if (!propertyName) continue;

          const propSourceId = Number(unwrapTypedIfcValue(member._localId).value) || null;
          const unit = extractUnitString(member.Unit);
          const { rawList, ifcType } = extractMemberValues(member);
          const parsed = classifyAndFormatValues(rawList, ifcType, unit, projectLengthUnit);

          const dedupKey = propSourceId
            ? `${effectiveOrigin}#id:${propSourceId}`
            : `${effectiveOrigin}#${psetSourceId || psetName}#${propertyName}#${JSON.stringify(rawList)}`;
          if (dedup.has(dedupKey)) continue;
          dedup.add(dedupKey);

          entries.push({
            origin: effectiveOrigin,
            psetName,
            propertyName,
            ifcValueType: ifcType,
            unit,
            isQuantity,
            isBlank: parsed.isBlank,
            kind: parsed.kind,
            values: parsed.values,
            sourceId: propSourceId || psetSourceId,
          });
        }
      }
    }

    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("_") || SKIP_RELATION_KEYS.has(k)) continue;
      if (v && typeof v === "object") {
        const nextOrigin =
          k === "IsTypedBy" || k === "DefinesOccurrence" || k === "RelatingType"
            ? "type"
            : effectiveOrigin;
        walk(v, nextOrigin, visited);
      }
    }
  }

  if (rawItem?.IsDefinedBy) walk(rawItem.IsDefinedBy, "instance", new Set());
  if (rawItem?.HasPropertySets) walk(rawItem.HasPropertySets, detectNodeOrigin(rawItem, "instance"), new Set());
  if (rawItem?.IsTypedBy) walk(rawItem.IsTypedBy, "type", new Set());
  if (rawItem?.DefinesOccurrence) walk(rawItem.DefinesOccurrence, "type", new Set());

  // Capture any unrecognized relation container holding property sets as "unknown" origin
  if (rawItem && typeof rawItem === "object") {
    const knownTop = new Set(["IsDefinedBy", "HasPropertySets", "IsTypedBy", "DefinesOccurrence", "ContainedInStructure"]);
    for (const [k, v] of Object.entries(rawItem)) {
      if (k.startsWith("_") || knownTop.has(k) || !v || typeof v !== "object") continue;
      if (Array.isArray(v) || "HasProperties" in v || "Quantities" in v) {
        walk(v, "unknown", new Set());
      }
    }
  }

  return entries;
}

/**
 * Builds deterministic effective Pset map (instance > type > unknown, honoring deliberate blank
 * instance overrides) for legacy record.properties consumers.
 */
export function buildEffectivePsetMap(nativeProperties = []) {
  const bySlot = new Map(); // `${pset}\0${prop}` -> { psetName, propertyName, instance: [], type: [], unknown: [] }
  for (const entry of nativeProperties || []) {
    const slotKey = `${entry.psetName}\0${entry.propertyName}`;
    let slot = bySlot.get(slotKey);
    if (!slot) {
      slot = { psetName: entry.psetName, propertyName: entry.propertyName, instance: [], type: [], unknown: [] };
      bySlot.set(slotKey, slot);
    }
    if (entry.origin === "instance") slot.instance.push(entry);
    else if (entry.origin === "type") slot.type.push(entry);
    else slot.unknown.push(entry);
  }

  const outGroups = new Map();
  for (const slot of bySlot.values()) {
    let chosen = [];
    if (slot.instance.length > 0) {
      chosen = slot.instance.filter((e) => !e.isBlank);
    } else if (slot.type.length > 0) {
      chosen = slot.type.filter((e) => !e.isBlank);
    } else {
      chosen = slot.unknown.filter((e) => !e.isBlank);
    }
    if (chosen.length === 0) continue;
    const firstVal = chosen[0]?.values?.[0];
    if (!firstVal) continue;
    if (!outGroups.has(slot.psetName)) outGroups.set(slot.psetName, {});
    outGroups.get(slot.psetName)[slot.propertyName] = firstVal.raw;
  }
  return outGroups;
}

/**
 * Collision-free serialization of a structured Field reference tuple.
 */
export function encodeFieldRef(field) {
  const norm = normalizeFieldRef(field);
  return JSON.stringify([norm.namespace, norm.origin, norm.category, norm.property]);
}

export function decodeFieldRef(encoded) {
  if (!encoded) return { namespace: "", origin: "", category: "", property: "" };
  if (typeof encoded === "object") return normalizeFieldRef(encoded);
  const str = String(encoded);
  if (str.startsWith("[")) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr) && arr.length >= 4) {
        return normalizeFieldRef({
          namespace: arr[0],
          origin: arr[1],
          category: arr[2],
          property: arr[3],
        });
      }
    } catch {
      /* fallback below */
    }
  }
  const idx = str.indexOf("::");
  if (idx >= 0) {
    return normalizeFieldRef({ category: str.slice(0, idx), property: str.slice(idx + 2) });
  }
  return { namespace: "", origin: "", category: "", property: str };
}

/**
 * Normalizes a structured or legacy `{ category, property }` field reference.
 * Existing category/property rules retain their prior normalized meaning while
 * non-normalized properties resolve to native effective values.
 */
export function normalizeFieldRef(raw = {}) {
  const category = String(raw?.category ?? "").trim();
  const property = String(raw?.property ?? "").trim();
  const nsRaw = String(raw?.namespace ?? "").trim().toLowerCase();
  const originRaw = String(raw?.origin ?? "").trim().toLowerCase();

  if (!category && !property && !nsRaw) {
    return { namespace: "", origin: "", category: "", property: "" };
  }

  if (nsRaw === "identity") {
    return { namespace: "identity", origin: "core", category: category || "Identity", property };
  }
  if (nsRaw === "dimensions") {
    return { namespace: "dimensions", origin: "normalized", category: category || "Dimensions", property };
  }
  if (nsRaw === "engineering") {
    const cat = category || CCP_TRAY_SYSTEM_PSET;
    const normProp = cat.toUpperCase() === CCP_TRAY_SYSTEM_PSET ? normalizeCcpTrayPropertyName(property) : property;
    return { namespace: "engineering", origin: "effective", category: cat, property: normProp };
  }
  if (nsRaw === "native") {
    const origin = ["instance", "type", "unknown", "effective"].includes(originRaw) ? originRaw : "effective";
    return { namespace: "native", origin, category, property };
  }

  // Legacy `{ category, property }` mapping
  const catLower = category.toLowerCase();
  const propLower = property.toLowerCase();

  if (catLower === "identity") {
    return { namespace: "identity", origin: "core", category: "Identity", property };
  }
  if (catLower === "dimensions" && NORMALIZED_DIM_PROPS.has(propLower)) {
    return { namespace: "dimensions", origin: "normalized", category: "Dimensions", property };
  }
  if (catLower === "ccp_tray_system") {
    return {
      namespace: "engineering",
      origin: "effective",
      category: CCP_TRAY_SYSTEM_PSET,
      property: normalizeCcpTrayPropertyName(property),
    };
  }
  return { namespace: "native", origin: "effective", category, property };
}

function formatNormalizedMm(mm) {
  if (mm === null || mm === undefined || !Number.isFinite(mm)) return null;
  const rounded = Math.round(mm * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded} mm` : `${rounded.toFixed(1)} mm`;
}

/**
 * Single centralized resolver for presence, matching, suggestions, catalog entries, and grouping.
 * Returns `{ kind, items: Array<{ normKey, label, lengthMm, numericValue, raw }> }`.
 */
export function resolveFieldValuesForRecord(record, fieldInput) {
  const ref = normalizeFieldRef(fieldInput);
  if (!ref.property) return { kind: "text", items: [] };

  const propLower = ref.property.toLowerCase();

  // 1. Core Identity
  if (ref.namespace === "identity") {
    if (propLower === "model") {
      const id = String(record?.modelId ?? "").trim();
      if (!id) return { kind: "text", items: [] };
      const label = String(record?.modelName || id).trim();
      return { kind: "text", items: [{ normKey: `m:${id}`, label, lengthMm: null, numericValue: null, raw: label }] };
    }
    const idBag = record?.properties?.Identity || {};
    for (const [k, v] of Object.entries(idBag)) {
      if (k.toLowerCase() === propLower && v !== null && v !== undefined && String(v).trim() !== "") {
        const str = String(v).trim();
        return { kind: "text", items: [{ normKey: `v:${str.toLowerCase()}`, label: str, lengthMm: null, numericValue: null, raw: str }] };
      }
    }
    return { kind: "text", items: [] };
  }

  // 2. Normalized Viewer Dimensions
  if (ref.namespace === "dimensions") {
    const mm = record?.dimensionsMm?.[propLower] ?? null;
    if (mm !== null && Number.isFinite(mm)) {
      const label = formatNormalizedMm(mm);
      return {
        kind: "length",
        items: [{ normKey: `d:${Math.round(mm * 100)}`, label, lengthMm: mm, numericValue: mm, raw: mm }],
      };
    }
    const dimBag = record?.properties?.Dimensions || {};
    for (const [k, v] of Object.entries(dimBag)) {
      if (k.toLowerCase() === propLower && v !== null && v !== undefined && String(v).trim() !== "") {
        const parsed = parseExplicitLengthToMm(String(v), "IFCLENGTHMEASURE", "");
        if (parsed !== null) {
          const label = formatNormalizedMm(parsed);
          return {
            kind: "length",
            items: [{ normKey: `d:${Math.round(parsed * 100)}`, label, lengthMm: parsed, numericValue: parsed, raw: parsed }],
          };
        }
      }
    }
    return { kind: "length", items: [] };
  }

  // 3. Effective Engineering Overlays (CCP_TRAY_SYSTEM, normalized to canonical keys)
  if (ref.namespace === "engineering") {
    const normalizedEng = normalizeCcpTraySystemBag(record?.properties?.CCP_TRAY_SYSTEM || {}).values;
    const val = normalizedEng[ref.property];
    if (val === null || val === undefined) return { kind: "text", items: [] };
    const str = String(val).trim();
    if (!str) return { kind: "text", items: [] };
    return { kind: "text", items: [{ normKey: `v:${str.toLowerCase()}`, label: str, lengthMm: null, numericValue: null, raw: str }] };
  }

  // 4. Native IFC Properties (origin-aware: instance | type | unknown | effective)
  const catLower = ref.category.toLowerCase();
  const nativeList = Array.isArray(record?.nativeProperties) ? record.nativeProperties : null;

  if (nativeList) {
    const matching = nativeList.filter(
      (e) =>
        (!catLower || e.psetName.toLowerCase() === catLower) &&
        e.propertyName.toLowerCase() === propLower,
    );

    let chosen = [];
    if (ref.origin === "instance" || ref.origin === "type" || ref.origin === "unknown") {
      chosen = matching.filter((e) => e.origin === ref.origin && !e.isBlank);
    } else {
      // Effective precedence: instance (including deliberate blank override!) -> type -> unknown
      const inst = matching.filter((e) => e.origin === "instance");
      if (inst.length > 0) {
        chosen = inst.filter((e) => !e.isBlank);
      } else {
        const typ = matching.filter((e) => e.origin === "type");
        if (typ.length > 0) {
          chosen = typ.filter((e) => !e.isBlank);
        } else {
          chosen = matching.filter((e) => !e.isBlank);
        }
      }
    }

    if (chosen.length === 0) return { kind: "text", items: [] };

    const items = [];
    const seen = new Set();
    let kind = chosen[0].kind || "text";

    for (const entry of chosen) {
      if (entry.kind === "length") kind = "length";
      for (const valObj of entry.values || []) {
        let normKey;
        let label = valObj.display;
        if (valObj.kind === "length" && valObj.lengthMm !== null) {
          normKey = `d:${Math.round(valObj.lengthMm * 100)}`;
          if (typeof valObj.raw === "number") {
            label = formatNormalizedMm(valObj.lengthMm);
          }
        } else {
          normKey = `v:${String(label).toLowerCase()}`;
        }
        if (!seen.has(normKey)) {
          seen.add(normKey);
          items.push({
            normKey,
            label,
            lengthMm: valObj.lengthMm,
            numericValue: valObj.numericValue,
            raw: valObj.raw,
          });
        }
      }
    }
    return { kind, items };
  }

  // Fallback for pre-built synthetic records without `nativeProperties`
  const propsObj = record?.properties || {};
  const items = [];
  const seen = new Set();
  for (const [cName, entries] of Object.entries(propsObj)) {
    if (catLower && cName.toLowerCase() !== catLower) continue;
    if (!catLower && (cName === "Identity" || cName === "Dimensions" || cName === "CCP_TRAY_SYSTEM")) continue;
    for (const [pName, rawVal] of Object.entries(entries || {})) {
      if (pName.toLowerCase() !== propLower) continue;
      const list = Array.isArray(rawVal) ? rawVal : [rawVal];
      const parsed = classifyAndFormatValues(list, "", "");
      for (const v of parsed.values) {
        const normKey = v.lengthMm !== null ? `d:${Math.round(v.lengthMm * 100)}` : `v:${v.display.toLowerCase()}`;
        if (!seen.has(normKey)) {
          seen.add(normKey);
          items.push({
            normKey,
            label: v.display,
            lengthMm: v.lengthMm,
            numericValue: v.numericValue,
            raw: v.raw,
          });
        }
      }
    }
  }
  const kind = items[0]?.lengthMm !== null && items[0]?.lengthMm !== undefined ? "length" : items[0]?.numericValue !== null && items[0]?.numericValue !== undefined ? "number" : "text";
  return { kind, items };
}

/**
 * Builds structured field catalog entries across visible indexed records.
 */
export function buildCustomFieldCatalog(records = []) {
  const fieldsMap = new Map();

  const addField = (ref, label, kind = "text") => {
    const key = encodeFieldRef(ref);
    if (!fieldsMap.has(key)) {
      fieldsMap.set(key, {
        key,
        ...ref,
        label,
        kind,
      });
    } else if (kind === "length") {
      fieldsMap.get(key).kind = "length";
    }
  };

  for (const rec of records || []) {
    // Core Identity
    for (const prop of Object.keys(rec?.properties?.Identity || {})) {
      addField({ namespace: "identity", origin: "core", category: "Identity", property: prop }, `${prop} · Identity`, "text");
    }
    // Normalized Dimensions
    for (const prop of Object.keys(rec?.properties?.Dimensions || {})) {
      const suffix = rec?.dimensionSource === "bbox" ? " (Normalized / Est.)" : " (Normalized)";
      addField({ namespace: "dimensions", origin: "normalized", category: "Dimensions", property: prop }, `${prop} · Dimensions${suffix}`, "length");
    }
    // Engineering Overlays (normalized strictly within CCP_TRAY_SYSTEM — never expose aliases as separate fields)
    const normalizedEng = normalizeCcpTraySystemBag(rec?.properties?.CCP_TRAY_SYSTEM || {}).values;
    for (const prop of Object.keys(normalizedEng)) {
      addField({ namespace: "engineering", origin: "effective", category: CCP_TRAY_SYSTEM_PSET, property: prop }, `${prop} · Engineering`, "text");
    }
    // Origin-aware Native IFC Properties
    if (Array.isArray(rec?.nativeProperties)) {
      for (const entry of rec.nativeProperties) {
        if (entry.isBlank) continue;
        if (entry.psetName.toUpperCase() === "CCP_TRAY_SYSTEM") continue;
        const originLabel = entry.origin === "type" ? "Type" : entry.origin === "instance" ? "Instance" : "Unknown";
        addField(
          { namespace: "native", origin: entry.origin, category: entry.psetName, property: entry.propertyName },
          `${entry.propertyName} · ${entry.psetName} · ${originLabel}`,
          entry.kind,
        );
      }
    } else {
      // Fallback for synthetic records without nativeProperties
      for (const [cat, entries] of Object.entries(rec?.properties || {})) {
        if (cat === "Identity" || cat === "Dimensions" || cat === "CCP_TRAY_SYSTEM") continue;
        for (const prop of Object.keys(entries || {})) {
          addField({ namespace: "native", origin: "effective", category: cat, property: prop }, `${prop} · ${cat}`, "text");
        }
      }
    }
  }

  return Array.from(fieldsMap.values());
}

/**
 * Inherits native IFC properties (and missing normalized Pset dimensions) from
 * aggregated parent elements (IFCRELAGGREGATES / Decomposes) onto their 3D child
 * elements (e.g. Revizto fitting assemblies where the parent holds Dimensions/Other/General
 * and the child holds the clickable 3D mesh).
 *
 * Child-owned properties always keep precedence; CCP_TRAY_SYSTEM engineering tags
 * are never inherited from parent elements.
 */
export function inheritParentAggregateProperties(recordsMap, parentElementById) {
  if (!recordsMap || !parentElementById || parentElementById.size === 0) return;

  for (const [childId, childRec] of recordsMap.entries()) {
    if (!childRec) continue;
    let curId = parentElementById.get(childId);
    if (curId === undefined || curId === null) continue;

    const visited = new Set([childId]);
    const ancestors = [];
    while (curId !== undefined && curId !== null && !visited.has(curId) && ancestors.length < 4) {
      visited.add(curId);
      const pRec = recordsMap.get(curId);
      if (pRec) ancestors.push(pRec);
      curId = parentElementById.get(curId);
    }
    if (ancestors.length === 0) continue;

    if (!Array.isArray(childRec.nativeProperties)) childRec.nativeProperties = [];
    const existingSlots = new Set();
    const blankChildPropSlots = new Set();
    for (const e of childRec.nativeProperties) {
      // Reserve slot even when e.isBlank === true so an explicitly blank child property
      // is never overwritten by an inherited parent value.
      existingSlots.add(`${e.origin}\0${e.psetName.toLowerCase()}\0${e.propertyName.toLowerCase()}`);
      if (e.isBlank && e.origin === "instance") {
        blankChildPropSlots.add(`${e.psetName.toLowerCase()}\0${e.propertyName.toLowerCase()}`);
      }
    }

    for (const parentRec of ancestors) {
      for (const pe of parentRec.nativeProperties || []) {
        if (pe.isBlank) continue;
        if (pe.psetName.toUpperCase() === "CCP_TRAY_SYSTEM") continue;
        const propKeyLower = `${pe.psetName.toLowerCase()}\0${pe.propertyName.toLowerCase()}`;
        if (blankChildPropSlots.has(propKeyLower)) continue;
        const slot = `${pe.origin}\0${propKeyLower}`;
        if (existingSlots.has(slot)) continue;
        existingSlots.add(slot);
        childRec.nativeProperties.push({
          ...pe,
          // Preserve original owner ancestor ID rather than overwriting with an intermediate parent
          inheritedFromParentId: pe.inheritedFromParentId ?? parentRec.localId,
        });
      }

      // Merge non-colliding legacy Psets for Properties tree & legacy consumers
      for (const [cat, bag] of Object.entries(parentRec.properties || {})) {
        if (cat === "Identity" || cat === "Dimensions" || cat.toUpperCase() === "CCP_TRAY_SYSTEM") continue;
        if (!bag || typeof bag !== "object") continue;
        if (!childRec.properties[cat]) childRec.properties[cat] = {};
        for (const [k, v] of Object.entries(bag)) {
          const propKeyLower = `${cat.toLowerCase()}\0${k.toLowerCase()}`;
          if (blankChildPropSlots.has(propKeyLower)) continue;
          if (!(k in childRec.properties[cat]) && v !== undefined && v !== null && String(v).trim() !== "") {
            childRec.properties[cat][k] = v;
          }
        }
      }

      // Inherit normalized Pset dimensions if child had none or only bbox estimate
      if (
        (childRec.dimensionSource === "none" || childRec.dimensionSource === "bbox") &&
        parentRec.dimensionSource === "pset" &&
        parentRec.dimensionsMm
      ) {
        childRec.dimensionsMm = {
          width: childRec.dimensionSource === "none" ? parentRec.dimensionsMm.width : (parentRec.dimensionsMm.width ?? childRec.dimensionsMm.width),
          height: childRec.dimensionSource === "none" ? parentRec.dimensionsMm.height : (parentRec.dimensionsMm.height ?? childRec.dimensionsMm.height),
          length: childRec.dimensionSource === "none" ? parentRec.dimensionsMm.length : (parentRec.dimensionsMm.length ?? childRec.dimensionsMm.length),
          diameter: childRec.dimensionSource === "none" ? parentRec.dimensionsMm.diameter : (parentRec.dimensionsMm.diameter ?? childRec.dimensionsMm.diameter),
        };
        childRec.dimensionSource = "pset";
        if (parentRec.properties?.Dimensions) {
          childRec.properties.Dimensions = {
            ...parentRec.properties.Dimensions,
            ...(childRec.properties.Dimensions || {}),
          };
        }
      }
    }
  }
}
