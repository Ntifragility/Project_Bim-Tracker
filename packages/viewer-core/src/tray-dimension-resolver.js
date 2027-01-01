// packages/viewer-core/src/tray-dimension-resolver.js
// Single unified resolver for Cable Tray Width & Length source discovery,
// unit normalization, Auto resolution, explicit source mapping, and bulk
// selection aggregation. Shared by Properties sidebar and Excel export.
// Zero DOM / Three.js dependencies.

import { CCP_TRAY_SYSTEM_PSET } from "./ccp-tray-system-fields.js";

export const AUTO_SOURCE_REF = Object.freeze({ mode: "auto" });

const IFC_LENGTH_TYPES = new Set([
  "IFCLENGTHMEASURE",
  "IFCPOSITIVELENGTHMEASURE",
  "IFCNONNEGATIVELENGTHMEASURE",
  "QUANTITY_LENGTH",
]);

const NON_LINEAR_IFC_TYPES = new Set([
  "IFCPLANEANGLEMEASURE",
  "IFCPOSITIVEPLANEANGLEMEASURE",
  "IFCAREAMEASURE",
  "QUANTITY_AREA",
  "IFCVOLUMEMEASURE",
  "QUANTITY_VOLUME",
  "IFCMASSMEASURE",
  "QUANTITY_WEIGHT",
  "IFCCOUNTMEASURE",
  "QUANTITY_COUNT",
  "IFCTIMEMEASURE",
  "QUANTITY_TIME",
  "IFCBOOLEAN",
  "IFCLOGICAL",
  "IFCELECTRICCURRENTMEASURE",
  "IFCELECTRICVOLTAGEMEASURE",
  "IFCPOWERMEASURE",
  "IFCTHERMODYNAMICTEMPERATUREMEASURE",
]);

const NON_LINEAR_UNIT_TOKENS = [
  "DEGREE",
  "RADIAN",
  "SQUARE",
  "CUBIC",
  "GRAM",
  "KILOGRAM",
  "NEWTON",
  "PASCAL",
  "WATT",
  "VOLT",
  "AMPERE",
  "SECOND",
  "MINUTE",
  "HOUR",
  "KELVIN",
  "CELSIUS",
  "PERCENT",
];

// Explicit exclusion patterns: NEVER prioritize Rung Width as overall tray width
const WIDTH_EXCLUDED_RE =
  /\b(rung|pelda[nñ]o|escal[oó]n|flange|rail|wall\s*thickness|thickness|espesor|slot|bend\s*radius|radius|radio|spacing|espaciamiento|pitch|step|bolt|screw|nut|clearance|offset|elevation|elevaci[oó]n)\b/i;

const LENGTH_EXCLUDED_RE =
  /\b(rung|pelda[nñ]o|bolt|screw|thread|weld|spacing|espaciamiento|pitch|flange|wall\s*thickness|thickness|espesor|clearance|offset|elevation|elevaci[oó]n|radius|radio)\b/i;

const WIDTH_EXACT_PRIORITY = new Map([
  ["width", 100],
  ["ancho", 100],
  ["tray width", 98],
  ["traywidth", 98],
  ["cable tray width", 97],
  ["nominal width", 95],
  ["nominalwidth", 95],
  ["overall width", 94],
  ["overallwidth", 94],
  ["cross section width", 92],
  ["crosssectionwidth", 92],
  ["ancho de bandeja", 96],
  ["ancho bandeja", 96],
  ["ancho nominal", 95],
  ["estimated width", 80],
]);

const LENGTH_EXACT_PRIORITY = new Map([
  ["length", 100],
  ["longitud", 100],
  ["largo", 99],
  ["tray length", 98],
  ["traylength", 98],
  ["cable tray length", 97],
  ["nominal length", 95],
  ["nominallength", 95],
  ["overall length", 94],
  ["overalllength", 94],
  ["segment length", 93],
  ["segmentlength", 93],
  ["gross length", 91],
  ["grosslength", 91],
  ["net length", 90],
  ["netlength", 90],
  ["cut length", 89],
  ["cutlength", 89],
  ["run length", 88],
  ["longitud de bandeja", 96],
  ["longitud bandeja", 96],
  ["estimated length", 80],
]);

const WIDTH_FUZZY_RE = /\b(width|ancho)\b/i;
const LENGTH_FUZZY_RE = /\b(length|longitud|largo)\b/i;

const EXPLICIT_UNIT_RE =
  /^\s*([+-]?\d+(?:[.,]\d+)?)\s*([a-zA-Z°%"″'³²/]+)\s*$/;
const BARE_NUMBER_RE = /^\s*([+-]?\d+(?:[.,]\d+)?)\s*$/;
const FT_IN_RE =
  /^\s*([+-]?\d+(?:[.,]\d+)?)\s*'\s*-?\s*(\d+(?:[.,]\d+)?)\s*(?:"|″|in)?\s*$/i;

export function cleanDecimal(value, maxDecimals = 6) {
  if (!Number.isFinite(value)) return null;
  if (Object.is(value, -0) || Math.abs(value) < 1e-12) return 0;
  const factor = Math.pow(10, maxDecimals);
  return Math.round(value * factor) / factor;
}

export function mmToMetres(mm) {
  if (mm === null || mm === undefined || !Number.isFinite(Number(mm))) return null;
  return cleanDecimal(Number(mm) / 1000, 9);
}

export function mmToMillimetres(mm) {
  if (mm === null || mm === undefined || !Number.isFinite(Number(mm))) return null;
  return cleanDecimal(Number(mm), 3);
}

export function isExcludedSourcePset(psetName = "") {
  const upper = String(psetName ?? "").trim().toUpperCase();
  return upper === CCP_TRAY_SYSTEM_PSET || upper.startsWith("CCP_");
}

// Read the original magnitude before any conversion. Compound feet/inches
// have no single scalar to reinterpret and remain read-only.
function sourceScalar(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const match = BARE_NUMBER_RE.exec(raw) || EXPLICIT_UNIT_RE.exec(raw);
  if (!match) return null;
  const value = Number(match[1].replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

/**
 * Normalizes a DimensionSourceRef into either `{ mode: 'auto' }` or a canonical
 * `{ mode: 'property', psetName, propertyName, origin, isQuantity, occurrenceIndex }`.
 * Rejects circular CCP_* references.
 */
export function normalizeDimensionSourceRef(raw) {
  if (!raw || typeof raw !== "object") return AUTO_SOURCE_REF;
  const mode = String(raw.mode ?? "").trim().toLowerCase();
  if (mode !== "property") return AUTO_SOURCE_REF;
  const psetName = String(raw.psetName ?? "").trim();
  const propertyName = String(raw.propertyName ?? "").trim();
  if (!psetName || !propertyName || isExcludedSourcePset(psetName)) {
    return AUTO_SOURCE_REF;
  }
  const originRaw = String(raw.origin ?? "instance").trim().toLowerCase();
  const origin = originRaw === "type" || originRaw === "unknown" ? originRaw : "instance";
  const isQuantity = Boolean(raw.isQuantity);
  const occurrenceIndex = Math.max(0, Number.parseInt(raw.occurrenceIndex, 10) || 0);
  return {
    mode: "property",
    psetName,
    propertyName,
    origin,
    isQuantity,
    occurrenceIndex,
    ...(["mm", "cm", "m", "ft", "in"].includes(raw.fallbackUnit) ? { fallbackUnit: raw.fallbackUnit } : {}),
  };
}

export function encodeDimensionSourceRef(raw) {
  const ref = normalizeDimensionSourceRef(raw);
  if (ref.mode === "auto") return "auto";
  return JSON.stringify([
    ref.psetName,
    ref.propertyName,
    ref.origin,
    ref.isQuantity ? 1 : 0,
    ref.occurrenceIndex,
  ]);
}

export function decodeDimensionSourceRef(encoded) {
  if (!encoded || encoded === "auto") return AUTO_SOURCE_REF;
  if (typeof encoded === "object") return normalizeDimensionSourceRef(encoded);
  try {
    const arr = JSON.parse(String(encoded));
    if (Array.isArray(arr) && arr.length >= 2) {
      return normalizeDimensionSourceRef({
        mode: "property",
        psetName: arr[0],
        propertyName: arr[1],
        origin: arr[2] || "instance",
        isQuantity: Boolean(arr[3]),
        occurrenceIndex: Number(arr[4]) || 0,
      });
    }
  } catch {
    /* invalid encoded ref -> Auto */
  }
  return AUTO_SOURCE_REF;
}

export function formatOriginLabel(origin, isQuantity = false) {
  const base = origin === "type" ? "Type" : origin === "unknown" ? "Unknown" : "Instance";
  return isQuantity ? `Quantity · ${base}` : base;
}

export function formatDimensionSourceLabel(ref, { showOccurrence = false } = {}) {
  const norm = normalizeDimensionSourceRef(ref);
  if (norm.mode === "auto") return "Auto";
  const originText = formatOriginLabel(norm.origin, norm.isQuantity);
  const occSuffix = showOccurrence || norm.occurrenceIndex > 0 ? ` #${norm.occurrenceIndex + 1}` : "";
  return `${norm.psetName} → ${norm.propertyName} (${originText}${occSuffix})`;
}

/**
 * Maps an IFC unit string (e.g. `MILLI_METRE`, `METRE`, `INCH`, `FOOT`, `mm`, `m`)
 * to `{ unit, factorToMm }` or `{ unit: 'unknown', factorToMm: null }` if unrecognized.
 */
export function parseLinearUnitToken(rawUnit) {
  const trimmed = String(rawUnit ?? "").trim();
  if (!trimmed) return { unit: "", factorToMm: null, isKnownNonLinear: false };

  const lower = trimmed.toLowerCase();
  if (lower === "mm" || lower === "millimeter" || lower === "millimeters" || lower === "millimetre" || lower === "millimetres") {
    return { unit: "mm", factorToMm: 1, isKnownNonLinear: false };
  }
  if (lower === "cm" || lower === "centimeter" || lower === "centimeters" || lower === "centimetre" || lower === "centimetres") {
    return { unit: "cm", factorToMm: 10, isKnownNonLinear: false };
  }
  if (lower === "m" || lower === "meter" || lower === "meters" || lower === "metre" || lower === "metres") {
    return { unit: "m", factorToMm: 1000, isKnownNonLinear: false };
  }
  if (lower === "in" || lower === "inch" || lower === "inches" || lower === '"' || lower === "″") {
    return { unit: "in", factorToMm: 25.4, isKnownNonLinear: false };
  }
  if (lower === "ft" || lower === "foot" || lower === "feet" || lower === "'") {
    return { unit: "ft", factorToMm: 304.8, isKnownNonLinear: false };
  }

  const upper = trimmed.toUpperCase();
  for (const nonLin of NON_LINEAR_UNIT_TOKENS) {
    if (upper.includes(nonLin)) {
      return { unit: "unknown", factorToMm: null, isKnownNonLinear: true };
    }
  }
  if (upper.includes("MILLI") && (upper.includes("METRE") || upper.includes("METER"))) {
    return { unit: "mm", factorToMm: 1, isKnownNonLinear: false };
  }
  if (upper.includes("CENTI") && (upper.includes("METRE") || upper.includes("METER"))) {
    return { unit: "cm", factorToMm: 10, isKnownNonLinear: false };
  }
  if (upper.includes("INCH")) {
    return { unit: "in", factorToMm: 25.4, isKnownNonLinear: false };
  }
  if (upper.includes("FOOT") || upper.includes("FEET")) {
    return { unit: "ft", factorToMm: 304.8, isKnownNonLinear: false };
  }
  if (upper === "METRE" || upper === "METER" || upper.endsWith("_METRE") || upper.endsWith("_METER")) {
    // Reject unrecognized SI prefixes like KILO_METRE / MICRO_METRE unless handled
    if (upper === "METRE" || upper === "METER") {
      return { unit: "m", factorToMm: 1000, isKnownNonLinear: false };
    }
    if (upper.includes("KILO")) {
      return { unit: "km", factorToMm: 1_000_000, isKnownNonLinear: false };
    }
  }

  return { unit: "unknown", factorToMm: null, isKnownNonLinear: false };
}

/**
 * Parses a native property entry into a linear measurement result.
 * Respects explicit property string unit > explicit IFC unit > IFC project length unit.
 * Flags unknown units cleanly without fabricating conversions.
 */
export function parseNativeEntryMeasurement(entry, { projectLengthUnit = "", allowHeuristic = false } = {}) {
  if (!entry || entry.isBlank || !Array.isArray(entry.values) || entry.values.length === 0) {
    return {
      isLinearCandidate: false,
      unitStatus: "blank",
      valueMm: null,
      valueM: null,
      unit: "",
      rawDisplay: "",
      unitWarning: null,
    };
  }

  const upperType = String(entry.ifcValueType || "").trim().toUpperCase();
  if (NON_LINEAR_IFC_TYPES.has(upperType)) {
    return {
      isLinearCandidate: false,
      unitStatus: "non-linear",
      valueMm: null,
      valueM: null,
      unit: "",
      rawDisplay: String(entry.values[0]?.display ?? ""),
      unitWarning: `Non-linear IFC type (${upperType})`,
    };
  }

  const first = entry.values[0];
  const rawVal = first?.raw;
  const rawDisplay = String(first?.display ?? (rawVal ?? "")).trim();

  if (typeof rawVal === "boolean" || first?.kind === "boolean") {
    return {
      isLinearCandidate: false,
      unitStatus: "non-linear",
      valueMm: null,
      valueM: null,
      unit: "",
      rawDisplay,
      unitWarning: "Boolean property",
    };
  }

  // 1. Check explicit string formats (feet-inches or number + suffix)
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    const ftIn = FT_IN_RE.exec(trimmed);
    if (ftIn) {
      const ft = Number(ftIn[1].replace(",", "."));
      const inches = Number(ftIn[2].replace(",", "."));
      if (Number.isFinite(ft) && Number.isFinite(inches)) {
        const valueMm = cleanDecimal(ft * 304.8 + inches * 25.4, 6);
        return {
          isLinearCandidate: true,
          unitStatus: "ok",
          valueMm,
          valueM: mmToMetres(valueMm),
          unit: "ft",
          rawDisplay: trimmed,
          unitWarning: null,
        };
      }
    }

    const withUnit = EXPLICIT_UNIT_RE.exec(trimmed);
    if (withUnit) {
      const num = Number(withUnit[1].replace(",", "."));
      const token = withUnit[2];
      if (!Number.isFinite(num)) {
        return { isLinearCandidate: false, unitStatus: "non-linear", valueMm: null, valueM: null, unit: "", rawDisplay, unitWarning: null };
      }
      const parsed = parseLinearUnitToken(token);
      if (parsed.factorToMm !== null) {
        const valueMm = cleanDecimal(num * parsed.factorToMm, 6);
        return {
          isLinearCandidate: true,
          unitStatus: "ok",
          valueMm,
          valueM: mmToMetres(valueMm),
          unit: parsed.unit,
          rawDisplay: trimmed,
          unitWarning: null,
        };
      }
      if (parsed.isKnownNonLinear) {
        return {
          isLinearCandidate: false,
          unitStatus: "non-linear",
          valueMm: null,
          valueM: null,
          unit: "unknown",
          rawDisplay: trimmed,
          unitWarning: `Non-linear unit "${token}"`,
        };
      }
      // Unrecognized unit suffix on a numeric string -> flag unknown unit!
      return {
        isLinearCandidate: true,
        unitStatus: "unknown",
        valueMm: null,
        valueM: null,
        unit: "unknown",
        rawDisplay: trimmed,
        unitWarning: `Unknown unit "${token}"`,
      };
    }

    // Non-numeric text string (e.g. "900x100" or "Galvanized") -> not a linear scalar
    if (!BARE_NUMBER_RE.test(trimmed)) {
      return {
        isLinearCandidate: false,
        unitStatus: "non-linear",
        valueMm: null,
        valueM: null,
        unit: "",
        rawDisplay,
        unitWarning: null,
      };
    }
  }

  // 2. Numeric value (number or bare numeric string)
  const num =
    typeof rawVal === "number"
      ? rawVal
      : Number(String(rawVal ?? "").trim().replace(",", "."));
  if (!Number.isFinite(num)) {
    return {
      isLinearCandidate: false,
      unitStatus: "non-linear",
      valueMm: null,
      valueM: null,
      unit: "",
      rawDisplay,
      unitWarning: null,
    };
  }

  // Check explicit property unit node first
  if (entry.unit) {
    const parsed = parseLinearUnitToken(entry.unit);
    if (parsed.factorToMm !== null) {
      const valueMm = cleanDecimal(num * parsed.factorToMm, 6);
      return {
        isLinearCandidate: true,
        unitStatus: "ok",
        valueMm,
        valueM: mmToMetres(valueMm),
        unit: parsed.unit,
        rawDisplay: `${cleanDecimal(num, 4)} ${parsed.unit}`,
        unitWarning: null,
      };
    }
    return {
      isLinearCandidate: !parsed.isKnownNonLinear,
      unitStatus: parsed.isKnownNonLinear ? "non-linear" : "unknown",
      valueMm: null,
      valueM: null,
      unit: "unknown",
      rawDisplay,
      unitWarning: `Unknown unit "${entry.unit}"`,
    };
  }

  // Check IFC project length unit
  if (projectLengthUnit) {
    const parsedProj = parseLinearUnitToken(projectLengthUnit);
    if (parsedProj.factorToMm !== null) {
      const valueMm = cleanDecimal(num * parsedProj.factorToMm, 6);
      return {
        isLinearCandidate: true,
        unitStatus: "ok",
        valueMm,
        valueM: mmToMetres(valueMm),
        unit: parsedProj.unit,
        rawDisplay: `${cleanDecimal(num, 4)} ${parsedProj.unit}`,
        unitWarning: null,
      };
    }
    return {
      isLinearCandidate: true,
      unitStatus: "unknown",
      valueMm: null,
      valueM: null,
      unit: "unknown",
      rawDisplay,
      unitWarning: `Unknown project length unit "${projectLengthUnit}"`,
    };
  }

  // No explicit property unit and no IFC project length unit:
  // If allowHeuristic is true and it's a typed IFC length measure, use existing <10m heuristic for Auto compatibility.
  if (allowHeuristic && (IFC_LENGTH_TYPES.has(upperType) || first?.kind === "length")) {
    const inferredUnit = Math.abs(num) > 0 && Math.abs(num) < 10 ? "m" : "mm";
    const factor = inferredUnit === "m" ? 1000 : 1;
    const valueMm = cleanDecimal(num * factor, 6);
    return {
      isLinearCandidate: true,
      unitStatus: "ok",
      valueMm,
      valueM: mmToMetres(valueMm),
      unit: inferredUnit,
      rawDisplay: `${cleanDecimal(num, 4)} ${inferredUnit}`,
      unitWarning: null,
    };
  }

  // Unknown unit: numeric value with neither property unit nor project unit
  return {
    isLinearCandidate: true,
    unitStatus: "unknown",
    valueMm: null,
    valueM: null,
    unit: "unknown",
    rawDisplay: String(rawVal),
    unitWarning: "Unknown unit (no property or IFC project length unit)",
  };
}

function scoreCandidateForDimension(entry, dimension, measurement) {
  const propLower = String(entry.propertyName || "").trim().toLowerCase();
  const propCompact = propLower.replace(/[^a-z0-9]/g, "");
  const psetLower = String(entry.psetName || "").trim().toLowerCase();

  let baseScore = 0;
  let isSuggested = false;

  if (dimension === "width") {
    if (WIDTH_EXCLUDED_RE.test(propLower)) {
      // Never prioritize Rung Width (or flange/rail/thickness/spacing) as overall tray width
      return { isSuggested: false, score: -100 };
    }
    if (WIDTH_EXACT_PRIORITY.has(propLower)) {
      baseScore = WIDTH_EXACT_PRIORITY.get(propLower);
      isSuggested = true;
    } else if (WIDTH_EXACT_PRIORITY.has(propCompact)) {
      baseScore = WIDTH_EXACT_PRIORITY.get(propCompact);
      isSuggested = true;
    } else if (WIDTH_FUZZY_RE.test(propLower)) {
      baseScore = 70;
      isSuggested = true;
    }
  } else {
    if (LENGTH_EXCLUDED_RE.test(propLower)) {
      return { isSuggested: false, score: -100 };
    }
    if (LENGTH_EXACT_PRIORITY.has(propLower)) {
      baseScore = LENGTH_EXACT_PRIORITY.get(propLower);
      isSuggested = true;
    } else if (LENGTH_EXACT_PRIORITY.has(propCompact)) {
      baseScore = LENGTH_EXACT_PRIORITY.get(propCompact);
      isSuggested = true;
    } else if (LENGTH_FUZZY_RE.test(propLower)) {
      baseScore = 70;
      isSuggested = true;
    }
  }

  // Slight bonuses for Dimensions pset, quantities, Instance origin, and known linear IFC type
  let bonus = 0;
  if (psetLower === "dimensions" || psetLower === "dimensiones") bonus += 15;
  else if (entry.isQuantity || psetLower.startsWith("qto_")) bonus += 10;
  if (entry.origin === "instance") bonus += 5;
  else if (entry.origin === "type") bonus += 2;
  if (IFC_LENGTH_TYPES.has(String(entry.ifcValueType || "").toUpperCase())) bonus += 4;
  if (measurement.unitStatus === "unknown") bonus -= 5;

  return { isSuggested, score: baseScore + bonus };
}

/**
 * Discovers all candidate linear measurement sources on a single element record.
 * Excludes CCP_TRAY_SYSTEM / CCP_* derived properties to prevent circular references.
 * Distinguishes identically named sources by (psetName, propertyName, origin, isQuantity, occurrenceIndex).
 */
export function discoverDimensionCandidates(record, dimension = "width", { projectLengthUnit = "" } = {}) {
  const effectiveProjectUnit = projectLengthUnit || record?.projectLengthUnit || "";
  const nativeList = Array.isArray(record?.nativeProperties) ? record.nativeProperties : [];

  // Track slot occurrences so duplicate entries with identical (pset, prop, origin, isQuantity) stay distinct
  const slotCounts = new Map();
  const candidates = [];

  for (const entry of nativeList) {
    if (!entry?.psetName || !entry?.propertyName) continue;
    if (isExcludedSourcePset(entry.psetName)) continue;

    const origin =
      entry.origin === "type" || entry.origin === "unknown" ? entry.origin : "instance";
    const isQuantity = Boolean(entry.isQuantity);
    const slotKey = `${entry.psetName}\0${entry.propertyName}\0${origin}\0${isQuantity ? 1 : 0}`;
    const occurrenceIndex = slotCounts.get(slotKey) || 0;
    slotCounts.set(slotKey, occurrenceIndex + 1);

    const measurement = parseNativeEntryMeasurement(entry, {
      projectLengthUnit: effectiveProjectUnit,
      allowHeuristic: false,
    });
    if (!measurement.isLinearCandidate) continue;

    const ref = {
      mode: "property",
      psetName: entry.psetName,
      propertyName: entry.propertyName,
      origin,
      isQuantity,
      occurrenceIndex,
    };
    const { isSuggested, score } = scoreCandidateForDimension(entry, dimension, measurement);

    candidates.push({
      ref,
      refKey: encodeDimensionSourceRef(ref),
      psetName: entry.psetName,
      propertyName: entry.propertyName,
      origin,
      displayOrigin: formatOriginLabel(origin, isQuantity),
      isQuantity,
      occurrenceIndex,
      ifcValueType: entry.ifcValueType || "",
      rawUnit: entry.unit || "",
      isSuggested,
      relevanceScore: score,
      unitStatus: measurement.unitStatus,
      unitWarning: measurement.unitWarning,
      unit: measurement.unit,
      valueMm: measurement.valueMm,
      valueM: measurement.valueM,
      rawDisplay: measurement.rawDisplay,
      entry,
    });
  }

  // Flag slots with >1 occurrence so UI shows #1, #2 explicitly
  for (const c of candidates) {
    const slotKey = `${c.psetName}\0${c.propertyName}\0${c.origin}\0${c.isQuantity ? 1 : 0}`;
    c.hasDuplicateInSlot = (slotCounts.get(slotKey) || 0) > 1;
    c.label = formatDimensionSourceLabel(c.ref, { showOccurrence: c.hasDuplicateInSlot });
  }

  candidates.sort((a, b) => {
    if (a.isSuggested !== b.isSuggested) return a.isSuggested ? -1 : 1;
    if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
    const psetCmp = a.psetName.localeCompare(b.psetName, undefined, { sensitivity: "base" });
    if (psetCmp !== 0) return psetCmp;
    const propCmp = a.propertyName.localeCompare(b.propertyName, undefined, { sensitivity: "base" });
    if (propCmp !== 0) return propCmp;
    if (a.origin !== b.origin) return a.origin === "instance" ? -1 : 1;
    return a.occurrenceIndex - b.occurrenceIndex;
  });

  return candidates;
}

/**
 * Formats a resolved dimension value for sidebar display in its canonical unit:
 * - width -> mm (e.g. "300 mm", "76 mm")
 * - length -> m (e.g. "3.04 m", "0.08 m")
 */
const lengthDisplay = new Intl.NumberFormat("en-US", {
  useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2,
});

export function formatTrayMetres(value) {
  return Number.isFinite(value) ? lengthDisplay.format(value) : "";
}

export function formatResolvedDimensionDisplay(valueMm, dimension = "width") {
  if (valueMm === null || valueMm === undefined || !Number.isFinite(Number(valueMm))) return "";
  if (dimension === "length") {
    const m = mmToMetres(valueMm);
    return `${formatTrayMetres(m)} m`;
  }
  const mm = mmToMillimetres(valueMm);
  return `${mm} mm`;
}

/**
 * Resolves a single element's Width or Length in Auto mode using the existing
 * priority rules (Dimensions pset > quantities > other psets; Instance > Type;
 * never Rung Width; 3D bounding-box fallback when no matching property exists).
 */
export function resolveAutoTrayDimension(record, dimension = "width", { projectLengthUnit = "" } = {}) {
  const effectiveProjectUnit = projectLengthUnit || record?.projectLengthUnit || "";
  const candidates = discoverDimensionCandidates(record, dimension, {
    projectLengthUnit: effectiveProjectUnit,
  });

  // Only consider suggested candidates for Auto (excludes Rung Width, flange thickness, etc.)
  const suggested = candidates.filter((c) => c.isSuggested);

  // First try candidates that already parsed cleanly with known units
  const cleanSuggested = suggested.find((c) => c.unitStatus === "ok" && c.valueMm !== null);
  if (cleanSuggested) {
    return {
      status: "ok",
      mode: "auto",
      dimension,
      sourceKind: "property",
      valueMm: cleanSuggested.valueMm,
      valueM: cleanSuggested.valueM,
      unit: dimension === "length" ? "m" : "mm",
      sourceUnit: cleanSuggested.unit,
      canSetUnit: sourceScalar(cleanSuggested.entry.values[0]?.raw) !== null,
      displayValue: formatResolvedDimensionDisplay(cleanSuggested.valueMm, dimension),
      rawDisplay: cleanSuggested.rawDisplay,
      chosenRef: cleanSuggested.ref,
      chosenRefKey: cleanSuggested.refKey,
      chosenLabel: cleanSuggested.label,
      warning: null,
    };
  }

  // Do not infer units from magnitude. Allow the user to identify the source unit.
  const unknownCandidate = suggested.find((c) => c.unitStatus === "unknown");
  if (unknownCandidate) {
    return {
      status: "unknown-unit",
      mode: "auto",
      dimension,
      sourceKind: "property",
      valueMm: null,
      valueM: null,
      unit: "unknown",
      sourceUnit: "unknown",
      displayValue: "",
      canSetUnit: sourceScalar(unknownCandidate.entry.values[0]?.raw) !== null,
      rawDisplay: unknownCandidate.rawDisplay,
      chosenRef: unknownCandidate.ref,
      chosenRefKey: unknownCandidate.refKey,
      chosenLabel: unknownCandidate.label,
      warning: unknownCandidate.unitWarning || "Unknown unit",
    };
  }

  // Fallback to 3D bounding box when no matching property exists
  const box = record?.boxSizeM;
  if (box && Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.z)) {
    const axes = [Math.abs(box.x), Math.abs(box.y), Math.abs(box.z)].filter((v) => v > 0).sort((a, b) => a - b);
    if (axes.length >= 2) {
      const boxM = dimension === "length" ? axes[axes.length - 1] : axes[axes.length === 3 ? 1 : 0];
      if (boxM > 0.001) {
        const valueMm = cleanDecimal(boxM * 1000, 3);
        return {
          status: "ok",
          mode: "auto",
          dimension,
          sourceKind: "bbox",
          valueMm,
          valueM: mmToMetres(valueMm),
          unit: dimension === "length" ? "m" : "mm",
          sourceUnit: "m",
          displayValue: formatResolvedDimensionDisplay(valueMm, dimension),
          rawDisplay: `${cleanDecimal(boxM, 3)} m`,
          chosenRef: null,
          chosenRefKey: "auto",
          chosenLabel: "3D Bounding Box",
          warning: null,
        };
      }
    }
  }

  // Fallback to pre-computed record.dimensionsMm only when nativeProperties was not populated
  const preMm = record?.dimensionsMm?.[dimension];
  if (
    (!Array.isArray(record?.nativeProperties) || record.nativeProperties.length === 0) &&
    preMm !== null &&
    preMm !== undefined &&
    Number.isFinite(Number(preMm))
  ) {
    const valueMm = cleanDecimal(Number(preMm), 6);
    return {
      status: "ok",
      mode: "auto",
      dimension,
      sourceKind: record?.dimensionSource === "bbox" ? "bbox" : "property",
      valueMm,
      valueM: mmToMetres(valueMm),
      unit: dimension === "length" ? "m" : "mm",
      sourceUnit: "mm",
      displayValue: formatResolvedDimensionDisplay(valueMm, dimension),
      rawDisplay: formatResolvedDimensionDisplay(valueMm, dimension),
      chosenRef: null,
      chosenRefKey: "auto",
      chosenLabel: record?.dimensionSource === "bbox" ? "3D Bounding Box" : "Auto",
      warning: null,
    };
  }

  return {
    status: "empty",
    mode: "auto",
    dimension,
    sourceKind: "none",
    valueMm: null,
    valueM: null,
    unit: dimension === "length" ? "m" : "mm",
    sourceUnit: "",
    displayValue: "",
    rawDisplay: "",
    chosenRef: null,
    chosenRefKey: "auto",
    chosenLabel: "None",
    warning: null,
  };
}

/**
 * Single unified entry point used by BOTH Properties sidebar and Excel export.
 * Resolves Width or Length for a single element given an optional DimensionSourceRef.
 *
 * - If mappingRef is Auto (or omitted): resolves via `resolveAutoTrayDimension`.
 * - If mappingRef is an explicit property reference:
 *   - Resolves its current value on this element.
 *   - If missing or blank: flags `status: 'missing'` and leaves value blank (`null`/`""`).
 *     NEVER silently switches to Auto or substitutes 0.
 *   - If unit is unknown: flags `status: 'unknown-unit'` and leaves value blank (`null`/`""`).
 */
export function resolveTrayDimension(record, dimension = "width", mappingRef = AUTO_SOURCE_REF, { projectLengthUnit = "" } = {}) {
  const normRef = normalizeDimensionSourceRef(mappingRef);
  if (normRef.mode === "auto") {
    return resolveAutoTrayDimension(record, dimension, { projectLengthUnit });
  }

  const effectiveProjectUnit = projectLengthUnit || record?.projectLengthUnit || "";
  const targetKey = encodeDimensionSourceRef(normRef);
  const candidates = discoverDimensionCandidates(record, dimension, {
    projectLengthUnit: effectiveProjectUnit,
  });

  const match = candidates.find((c) => c.refKey === targetKey) || null;
  if (!match) {
    return {
      status: "missing",
      mode: "property",
      dimension,
      sourceKind: "missing",
      valueMm: null,
      valueM: null,
      unit: dimension === "length" ? "m" : "mm",
      sourceUnit: "",
      displayValue: "",
      rawDisplay: "",
      chosenRef: normRef,
      chosenRefKey: targetKey,
      chosenLabel: formatDimensionSourceLabel(normRef),
      warning: `Missing source: ${formatDimensionSourceLabel(normRef)}`,
    };
  }

  const scalar = sourceScalar(match.entry.values[0]?.raw);
  const canSetUnit = scalar !== null;
  if (canSetUnit && normRef.fallbackUnit) {
    const parsed = parseNativeEntryMeasurement({
      ...match.entry,
      values: [{ raw: scalar }],
      unit: normRef.fallbackUnit,
    });
    if (parsed.unitStatus === "ok") {
      return {
        ...parsed, status: "ok", mode: "property", dimension, sourceKind: "property",
        canSetUnit, sourceUnit: parsed.unit, fallbackUnit: parsed.unit, unit: dimension === "length" ? "m" : "mm",
        displayValue: formatResolvedDimensionDisplay(parsed.valueMm, dimension),
        chosenRef: match.ref, chosenRefKey: targetKey, chosenLabel: match.label, warning: null,
      };
    }
  }
  if (match.unitStatus === "unknown" || match.valueMm === null) {
    return {
      status: "unknown-unit",
      mode: "property",
      dimension,
      sourceKind: "property",
      valueMm: null,
      valueM: null,
      unit: "unknown",
      sourceUnit: "unknown",
      displayValue: "",
      canSetUnit,
      rawDisplay: match.rawDisplay,
      chosenRef: match.ref,
      chosenRefKey: match.refKey,
      chosenLabel: match.label,
      warning: match.unitWarning || `Unknown unit on ${match.label}`,
    };
  }

  return {
    status: "ok",
    mode: "property",
    dimension,
    sourceKind: "property",
    valueMm: match.valueMm,
    valueM: match.valueM,
    unit: dimension === "length" ? "m" : "mm",
    sourceUnit: match.unit,
    canSetUnit,
    displayValue: formatResolvedDimensionDisplay(match.valueMm, dimension),
    rawDisplay: match.rawDisplay,
    chosenRef: match.ref,
    chosenRefKey: match.refKey,
    chosenLabel: match.label,
    warning: null,
  };
}

/**
 * Resolves both Width and Length for an element and returns Excel-ready values
 * converted once to each output column's expected unit:
 * - anchoMm: number (mm) or "" if missing/unknown/empty
 * - longitudM: number (m) or "" if missing/unknown/empty (e.g. 76 mm -> 0.076)
 */
export function resolveTrayElementDimensionsForOutput(
  record,
  elementMapping = null,
  { projectLengthUnit = "" } = {},
) {
  const widthRes = resolveTrayDimension(record, "width", elementMapping?.width || AUTO_SOURCE_REF, {
    projectLengthUnit,
  });
  const lengthRes = resolveTrayDimension(record, "length", elementMapping?.length || AUTO_SOURCE_REF, {
    projectLengthUnit,
  });

  const anchoMm = widthRes.status === "ok" && widthRes.valueMm !== null ? mmToMillimetres(widthRes.valueMm) : "";
  const longitudM = lengthRes.status === "ok" && lengthRes.valueM !== null ? lengthRes.valueM : "";

  return {
    width: widthRes,
    length: lengthRes,
    Width: anchoMm,
    Length: longitudM,
    anchoMm,
    longitudM,
  };
}

/**
 * Aggregates dimension resolution and candidate source availability across
 * a single or multi-element selection (including selections from Find Tags).
 */
export function summarizeSelectionDimensions(
  records = [],
  dimension = "width",
  mappingsByKey = new Map(),
  { projectLengthUnit = "" } = {},
) {
  const list = Array.isArray(records) ? records.filter(Boolean) : [];
  const totalCount = list.length;

  const resolvedDisplays = new Set();
  const activeRefKeys = new Set();
  const autoChosenLabels = new Set();
  const missingKeys = [];
  const unknownUnitKeys = [];
  const perElementResults = [];

  // Aggregated candidate map: refKey -> aggregate metadata
  const candidateMap = new Map();

  for (const rec of list) {
    const elKey = rec.key || `${rec.modelId}:${rec.localId}`;
    const elMapping =
      mappingsByKey instanceof Map
        ? mappingsByKey.get(elKey)
        : mappingsByKey?.[elKey] || null;
    const activeRef = normalizeDimensionSourceRef(elMapping?.[dimension]);
    const activeKey = encodeDimensionSourceRef(activeRef);
    activeRefKeys.add(activeKey);

    const resolved = resolveTrayDimension(rec, dimension, activeRef, { projectLengthUnit });
    perElementResults.push({ key: elKey, record: rec, resolved });

    if (resolved.status === "missing") {
      missingKeys.push(elKey);
      resolvedDisplays.add("");
    } else if (resolved.status === "unknown-unit") {
      unknownUnitKeys.push(elKey);
      resolvedDisplays.add("");
    } else {
      resolvedDisplays.add(resolved.displayValue || "");
    }

    if (activeRef.mode === "auto") {
      autoChosenLabels.add(resolved.chosenLabel || "None");
    }

    const candidates = discoverDimensionCandidates(rec, dimension, { projectLengthUnit });
    const seenOnElement = new Set();
    for (const cand of candidates) {
      if (seenOnElement.has(cand.refKey)) continue;
      seenOnElement.add(cand.refKey);

      let agg = candidateMap.get(cand.refKey);
      if (!agg) {
        agg = {
          ref: cand.ref,
          refKey: cand.refKey,
          psetName: cand.psetName,
          propertyName: cand.propertyName,
          origin: cand.origin,
          displayOrigin: cand.displayOrigin,
          isQuantity: cand.isQuantity,
          occurrenceIndex: cand.occurrenceIndex,
          hasDuplicateInSlot: cand.hasDuplicateInSlot,
          label: cand.label,
          isSuggested: cand.isSuggested,
          relevanceScore: cand.relevanceScore,
          availableCount: 0,
          totalCount,
          availableKeys: [],
          liveDisplays: new Set(),
          unknownUnitCount: 0,
        };
        candidateMap.set(cand.refKey, agg);
      } else {
        if (cand.isSuggested) agg.isSuggested = true;
        if (cand.relevanceScore > agg.relevanceScore) agg.relevanceScore = cand.relevanceScore;
        if (cand.hasDuplicateInSlot) {
          agg.hasDuplicateInSlot = true;
          agg.label = formatDimensionSourceLabel(agg.ref, { showOccurrence: true });
        }
      }

      agg.availableCount += 1;
      agg.availableKeys.push(elKey);
      if (cand.unitStatus === "unknown") {
        agg.unknownUnitCount += 1;
        agg.liveDisplays.add(`${cand.rawDisplay} (unknown unit)`);
      } else {
        agg.liveDisplays.add(cand.rawDisplay);
      }
    }
  }

  const allElementKeys = list.map((r) => r.key || `${r.modelId}:${r.localId}`);
  const aggregatedCandidates = Array.from(candidateMap.values()).map((agg) => {
    const availSet = new Set(agg.availableKeys);
    const unavailableKeys = allElementKeys.filter((k) => !availSet.has(k));
    const liveValueSummary =
      agg.liveDisplays.size === 0
        ? "-"
        : agg.liveDisplays.size === 1
          ? Array.from(agg.liveDisplays)[0]
          : "Varies";
    return {
      ref: agg.ref,
      refKey: agg.refKey,
      psetName: agg.psetName,
      propertyName: agg.propertyName,
      origin: agg.origin,
      displayOrigin: agg.displayOrigin,
      isQuantity: agg.isQuantity,
      occurrenceIndex: agg.occurrenceIndex,
      hasDuplicateInSlot: agg.hasDuplicateInSlot,
      label: agg.label,
      isSuggested: agg.isSuggested,
      relevanceScore: agg.relevanceScore,
      availableCount: agg.availableCount,
      totalCount,
      availableKeys: agg.availableKeys,
      unavailableKeys,
      liveValueSummary,
      unknownUnitCount: agg.unknownUnitCount,
    };
  });

  aggregatedCandidates.sort((a, b) => {
    if (a.isSuggested !== b.isSuggested) return a.isSuggested ? -1 : 1;
    if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
    if (b.availableCount !== a.availableCount) return b.availableCount - a.availableCount;
    return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
  });

  let resolvedDisplay = "-";
  if (totalCount > 0) {
    if (resolvedDisplays.size === 1) {
      const only = Array.from(resolvedDisplays)[0];
      resolvedDisplay = only === "" ? (missingKeys.length > 0 || unknownUnitKeys.length > 0 ? "" : "-") : only;
    } else {
      resolvedDisplay = "Varies";
    }
  }

  let activeRefKey = "auto";
  let activeSourceLabel = "Auto";
  if (activeRefKeys.size > 1) {
    activeRefKey = "varies";
    activeSourceLabel = "Varies";
  } else if (activeRefKeys.size === 1) {
    activeRefKey = Array.from(activeRefKeys)[0];
    if (activeRefKey === "auto") {
      if (autoChosenLabels.size === 1) {
        const chosen = Array.from(autoChosenLabels)[0];
        activeSourceLabel = chosen && chosen !== "None" ? `Auto · ${chosen}` : "Auto";
      } else {
        activeSourceLabel = "Auto · Varies";
      }
    } else {
      const decoded = decodeDimensionSourceRef(activeRefKey);
      const matchingCand = aggregatedCandidates.find((c) => c.refKey === activeRefKey);
      activeSourceLabel = matchingCand ? matchingCand.label : formatDimensionSourceLabel(decoded);
    }
  }

  const autoSummaryLabel =
    autoChosenLabels.size === 1
      ? Array.from(autoChosenLabels)[0]
      : autoChosenLabels.size > 1
        ? "Varies per element"
        : "None";

  return {
    dimension,
    totalCount,
    resolvedDisplay,
    activeRefKey,
    activeSourceLabel,
    autoSummaryLabel,
    missingCount: missingKeys.length,
    missingKeys,
    unknownUnitCount: unknownUnitKeys.length,
    unknownUnitKeys,
    candidates: aggregatedCandidates,
    suggestedCandidates: aggregatedCandidates.filter((c) => c.isSuggested),
    perElementResults,
  };
}
