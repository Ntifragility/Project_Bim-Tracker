// packages/viewer-core/src/navisworks-query.js
// Pure Navisworks-parity element identity/dimension normalizer, 4-mode Selection Tree
// builder (Standard | Compact | Properties | Sets), Find Items rule evaluator, and
// Select Same preset generator. Zero DOM / Three.js dependencies.

import {
  normalizeCcpTraySystemBag,
} from "./ccp-tray-system-fields.js";
import {
  collectOriginAwareNativeProperties,
  buildEffectivePsetMap,
  normalizeFieldRef,
  resolveFieldValuesForRecord,
  parseNativeLengthFilterToMm,
  parseTypedNumericFilter,
} from "./native-property-resolver.js";
import { resolveSelectionSetMembers } from "./saved-sets-repository.js";

const SPATIAL_CONTAINER_CATEGORIES = new Set([
  "IFCPROJECT",
  "IFCSITE",
  "IFCBUILDING",
  "IFCBUILDINGSTOREY",
  "IFCSPACE",
]);

const NON_SELECTABLE_EXACT_CATEGORIES = new Set([
  "IFCPROPERTYSET",
  "IFCELEMENTQUANTITY",
  "IFCOWNERHISTORY",
  "IFCAPPLICATION",
  "IFCPERSON",
  "IFCORGANIZATION",
  "IFCPERSONANDORGANIZATION",
  "IFCSIUNIT",
  "IFCCONVERSIONBASEDUNIT",
  "IFCUNITASSIGNMENT",
  "IFCDIMENSIONALEXPONENTS",
  "IFCMEASUREWITHUNIT",
  "IFCDIRECTION",
  "IFCLOCALPLACEMENT",
  "IFCPRODUCTDEFINITIONSHAPE",
  "IFCMAPPEDITEM",
  "IFCCLOSEDSHELL",
  "IFCOPENSHELL",
  "IFCBOUNDINGBOX",
  "IFCGROUP",
  "IFCSYSTEM",
  "IFCTYPEOBJECT",
  "IFCTYPEPRODUCT",
  "IFCPOSTALADDRESS",
  "IFCTELECOMADDRESS",
  "IFCPRESENTATIONLAYERASSIGNMENT",
]);

const NON_SELECTABLE_PREFIXES = [
  "IFCREL",
  "IFCPROPERTY",
  "IFCQUANTITY",
  "IFCCARTESIAN",
  "IFCAXIS",
  "IFCREPRESENTATION",
  "IFCSHAPE",
  "IFCGEOMETRIC",
  "IFCMATERIAL",
  "IFCSTYLE",
  "IFCSURFACE",
  "IFCCOLOUR",
  "IFCPROFILE",
  "IFCEXTRUDED",
  "IFCTRIANGULATED",
  "IFCPOLY",
  "IFCFACE",
  "IFCINDEXED",
  "IFCCLASSIFICATION",
  "IFCDOCUMENT",
  "IFCPRESENTATION",
];

export function isNonSelectableMetadataCategory(rawCategory) {
  const upper = String(rawCategory || "").trim().toUpperCase();
  if (!upper) return false;
  if (SPATIAL_CONTAINER_CATEGORIES.has(upper)) return true;
  if (NON_SELECTABLE_EXACT_CATEGORIES.has(upper)) return true;
  if (upper.endsWith("TYPE") || upper.endsWith("STYLE")) return true;
  for (const p of NON_SELECTABLE_PREFIXES) {
    if (upper.startsWith(p)) return true;
  }
  return false;
}

export function isSelectableElementRecord(record) {
  if (!record || typeof record !== "object") return false;
  const rawCat = record.ifcClassUpper || record.ifcClass || record.properties?.Identity?.["IFC Class"] || "";
  return !isNonSelectableMetadataCategory(rawCat);
}

/**
 * Shared quick-search matcher across Identity, engineering tags, and native values.
 * Multi-term space-separated AND search (case-insensitive).
 */
export function matchesQuickSearchRecord(rec, filterText = "") {
  const q = String(filterText || "").trim().toLowerCase();
  if (!q) return true;
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const eng = normalizeCcpTraySystemBag(rec?.properties?.CCP_TRAY_SYSTEM || {}).values;
  const haystack = [
    rec?.name,
    rec?.family,
    rec?.type,
    rec?.category,
    rec?.storey,
    rec?.modelName || rec?.modelId,
    rec?.globalId,
    rec?.localId != null ? `#${rec.localId}` : "",
    eng.CCP_Tag_Unico,
    eng.SystemTag,
    eng.Plano,
    eng.SubTipo,
    eng.Tension,
    eng.EscAcc,
    eng.Rev,
    eng.TipoMaterial,
  ]
    .filter((v) => v !== null && v !== undefined && String(v).trim() !== "")
    .join(" ")
    .toLowerCase();
  return terms.every((t) => haystack.includes(t));
}

const WIDTH_KEYS = new Set([
  "width",
  "nominalwidth",
  "overallwidth",
  "crosssectionwidth",
  "traywidth",
  "ancho",
  "estimated width",
]);

const HEIGHT_KEYS = new Set([
  "height",
  "nominalheight",
  "overallheight",
  "crosssectionheight",
  "depth",
  "trayheight",
  "alto",
  "altura",
  "estimated height",
]);

const LENGTH_KEYS = new Set([
  "length",
  "nominallength",
  "grosslength",
  "netlength",
  "cutlength",
  "longitud",
  "largo",
  "estimated length",
]);

const DIAMETER_KEYS = new Set([
  "diameter",
  "nominaldiameter",
  "outerdiameter",
  "innerdiameter",
  "outside diameter",
  "pipesize",
  "conduitsize",
  "diametro",
]);

export function makeElementKey(modelId, localId) {
  return `${String(modelId)}:${Number(localId)}`;
}

export function parseElementKey(key) {
  const str = String(key || "");
  const idx = str.lastIndexOf(":");
  if (idx <= 0) return null;
  const modelId = str.slice(0, idx);
  const localId = Number(str.slice(idx + 1));
  if (!Number.isFinite(localId)) return null;
  return { modelId, localId };
}

export function elementKeysToModelIdMap(keys = []) {
  const map = {};
  for (const key of keys || []) {
    const parsed = typeof key === "string" ? parseElementKey(key) : key;
    if (!parsed || !parsed.modelId || !Number.isFinite(Number(parsed.localId))) continue;
    if (!map[parsed.modelId]) map[parsed.modelId] = new Set();
    map[parsed.modelId].add(Number(parsed.localId));
  }
  return map;
}

export function unwrapIfcValue(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "value" in raw) {
    return raw.value;
  }
  return raw;
}

function compareNatural(a, b) {
  return String(a ?? "").localeCompare(String(b ?? ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

export function formatFriendlyIfcClass(rawCategory) {
  const upper = String(rawCategory || "IFCELEMENT").trim().toUpperCase();
  if (!upper.startsWith("IFC")) return upper || "IfcElement";
  const body = upper.slice(3);
  if (!body) return "IfcElement";
  return `Ifc${body.charAt(0)}${body.slice(1).toLowerCase()}`;
}

/**
 * Parses a raw BIM dimension value (number or string with optional unit suffix)
 * into millimetres (mm).
 *
 * @param {unknown} raw
 * @param {{ defaultUnit?: 'auto' | 'm' | 'mm', referenceAxisM?: number | null }} [opts]
 * @returns {number | null}
 */
export function parseDimensionToMm(raw, { defaultUnit = "auto", referenceAxisM = null } = {}) {
  const unwrapped = unwrapIfcValue(raw);
  if (unwrapped === null || unwrapped === undefined || unwrapped === "" || unwrapped === "-") {
    return null;
  }

  if (typeof unwrapped === "number") {
    if (!Number.isFinite(unwrapped) || unwrapped <= 0) return null;
    return scaleUnitlessToMm(unwrapped, defaultUnit, referenceAxisM);
  }

  const text = String(unwrapped).trim();
  if (!text) return null;

  // Feet & inches format e.g. 1'-6" or 0' 8"
  const ftIn = text.match(/^([+-]?\d+(?:[.,]\d+)?)\s*'\s*-?\s*(\d+(?:[.,]\d+)?)\s*(?:"|″|in)?$/i);
  if (ftIn) {
    const ft = Number(ftIn[1].replace(",", "."));
    const inches = Number(ftIn[2].replace(",", "."));
    if (Number.isFinite(ft) && Number.isFinite(inches)) {
      const mm = ft * 304.8 + inches * 25.4;
      return mm > 0 ? mm : null;
    }
  }

  const match = text.match(/^([+-]?\d+(?:[.,]\d+)?)\s*([a-zA-Z"″']+)?$/);
  if (!match) return null;

  const num = Number(match[1].replace(",", "."));
  if (!Number.isFinite(num) || num <= 0) return null;

  const unitRaw = (match[2] || "").trim().toLowerCase();
  if (!unitRaw) {
    return scaleUnitlessToMm(num, defaultUnit, referenceAxisM);
  }

  if (unitRaw === "mm" || unitRaw === "millimeter" || unitRaw === "millimeters" || unitRaw === "millimetre" || unitRaw === "millimetres") {
    return num;
  }
  if (unitRaw === "cm" || unitRaw === "centimeter" || unitRaw === "centimeters" || unitRaw === "centimetre") {
    return num * 10;
  }
  if (unitRaw === "m" || unitRaw === "meter" || unitRaw === "meters" || unitRaw === "metre" || unitRaw === "metres") {
    return num * 1000;
  }
  if (unitRaw === "in" || unitRaw === "inch" || unitRaw === "inches" || unitRaw === '"' || unitRaw === "″") {
    return num * 25.4;
  }
  if (unitRaw === "ft" || unitRaw === "foot" || unitRaw === "feet" || unitRaw === "'") {
    return num * 304.8;
  }

  return null;
}

function scaleUnitlessToMm(num, defaultUnit, referenceAxisM) {
  if (defaultUnit === "mm") return num;
  if (defaultUnit === "m") return num * 1000;

  // If we have a 3D bounding-box reference axis in metres and the raw number matches it closely
  // (e.g. a 12.5 m pipe stored as 12.5 in a metre-based IFC), treat as metres.
  if (Number.isFinite(referenceAxisM) && referenceAxisM > 0) {
    const ratioAsMetres = num / referenceAxisM;
    if (ratioAsMetres > 0.7 && ratioAsMetres < 1.4 && num >= 10) {
      return num * 1000;
    }
  }

  // Standard heuristic per spec R3: positive unitless values < 10 in IFC Psets are metres (0.2 -> 200 mm).
  if (num < 10) return num * 1000;
  return num;
}

/**
 * Formats a millimetre numeric value into a clean bucket label (snapping tiny float
 * jitter such as 199.95 mm or 200.0001 mm within 0.15 mm to 200 mm).
 */
export function formatMmBucket(mm) {
  if (!Number.isFinite(mm) || mm <= 0) return null;
  const nearestInt = Math.round(mm);
  if (Math.abs(mm - nearestInt) <= 0.15) {
    return `${nearestInt} mm`;
  }
  return `${Number(mm.toFixed(1))} mm`;
}

/**
 * Splits Revit / BIM `Family:Type:ElementId` or `Family:Type` strings cleanly.
 */
export function parseFamilyAndType(rawText, fallbackFamily = "IfcElement") {
  const clean = String(rawText || "").trim();
  if (!clean) {
    return { family: fallbackFamily, typeName: fallbackFamily };
  }
  const parts = clean.split(":").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3 && /^\d+$/.test(parts[parts.length - 1])) {
    return {
      family: parts[0] || fallbackFamily,
      typeName: parts.slice(1, -1).join(":") || parts[0] || fallbackFamily,
    };
  }
  if (parts.length === 2) {
    if (/^\d+$/.test(parts[1])) {
      return { family: parts[0] || fallbackFamily, typeName: parts[0] || fallbackFamily };
    }
    return { family: parts[0] || fallbackFamily, typeName: parts[1] || parts[0] || fallbackFamily };
  }
  return { family: clean, typeName: clean };
}

function collectPropertySetsRecursive(node, outGroups, visited = new Set()) {
  if (!node || typeof node !== "object" || visited.has(node)) return;
  visited.add(node);

  if (Array.isArray(node)) {
    for (const item of node) collectPropertySetsRecursive(item, outGroups, visited);
    return;
  }

  const propsList = Array.isArray(node.HasProperties)
    ? node.HasProperties
    : Array.isArray(node.Quantities)
      ? node.Quantities
      : null;

  if (propsList) {
    const groupName = String(
      unwrapIfcValue(node.Name) || (Array.isArray(node.Quantities) ? "Quantities" : "Property Set"),
    ).trim();
    if (groupName) {
      if (!outGroups.has(groupName)) outGroups.set(groupName, {});
      const bag = outGroups.get(groupName);
      for (const member of propsList) {
        if (!member || typeof member !== "object") continue;
        const propName = String(unwrapIfcValue(member.Name) ?? "").trim();
        if (!propName) continue;
        const rawVal = unwrapIfcValue(
          member.NominalValue ??
            member.LengthValue ??
            member.AreaValue ??
            member.VolumeValue ??
            member.CountValue ??
            member.WeightValue ??
            member.Description,
        );
        if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== "") {
          bag[propName] = rawVal;
        }
      }
    }
  }

  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith("_")) continue;
    if (v && typeof v === "object") {
      collectPropertySetsRecursive(v, outGroups, visited);
    }
  }
}

export function isSpatialContainerCategory(rawCategory) {
  return SPATIAL_CONTAINER_CATEGORIES.has(String(rawCategory || "").trim().toUpperCase());
}

/**
 * Normalizes a single Fragments / web-ifc element payload into an IndexedElementRecord.
 */
export function extractElementIdentityAndDimensions(
  rawItem = {},
  {
    modelId = "model",
    modelName = "Model.ifc",
    localId = 0,
    storey = "",
    boxSizeM = null,
    extraProps = null,
    projectLengthUnit = "",
  } = {},
) {
  const rawCat = String(
    unwrapIfcValue(rawItem?._category) ||
      unwrapIfcValue(rawItem?.category) ||
      unwrapIfcValue(rawItem?.ifcClass) ||
      "IFCELEMENT",
  )
    .trim()
    .toUpperCase();
  const friendlyClass = formatFriendlyIfcClass(rawCat);

  const name = String(unwrapIfcValue(rawItem?.Name) ?? "").trim();
  const objectType = String(unwrapIfcValue(rawItem?.ObjectType) ?? "").trim();
  const globalId = String(unwrapIfcValue(rawItem?.GlobalId ?? rawItem?._guid) ?? "").trim();
  const tagAttr = String(unwrapIfcValue(rawItem?.Tag) ?? "").trim();

  // Extract type-object name from IsTypedBy if present
  let typedByName = "";
  if (Array.isArray(rawItem?.IsTypedBy)) {
    for (const rel of rawItem.IsTypedBy) {
      const candidate = unwrapIfcValue(rel?.Name ?? rel?.RelatingType?.Name);
      if (candidate && String(candidate).trim()) {
        typedByName = String(candidate).trim();
        break;
      }
    }
  }

  // Family & Type priority per spec R2: IsTypedBy -> ObjectType -> Name -> friendlyClass
  const familySource = typedByName || objectType || name || "";
  const { family, typeName } = parseFamilyAndType(familySource, friendlyClass);

  // Resolve storey if embedded in ContainedInStructure
  let resolvedStorey = String(storey || "").trim();
  if (!resolvedStorey && Array.isArray(rawItem?.ContainedInStructure)) {
    for (const s of rawItem.ContainedInStructure) {
      const sName = unwrapIfcValue(s?.Name ?? s?.RelatingStructure?.Name);
      if (sName && String(sName).trim()) {
        resolvedStorey = String(sName).trim();
        break;
      }
    }
  }
  if (!resolvedStorey) resolvedStorey = "Unassigned Level";

  const nativeProperties = collectOriginAwareNativeProperties(rawItem, { projectLengthUnit });
  const psetGroups = buildEffectivePsetMap(nativeProperties);

  const sortedBoxAxesM =
    boxSizeM &&
    Number.isFinite(boxSizeM.x) &&
    Number.isFinite(boxSizeM.y) &&
    Number.isFinite(boxSizeM.z)
      ? [boxSizeM.x, boxSizeM.y, boxSizeM.z].filter((v) => v > 0).sort((a, b) => a - b)
      : [];
  const maxBoxAxisM = sortedBoxAxesM.length ? sortedBoxAxesM[sortedBoxAxesM.length - 1] : null;
  const midBoxAxisM = sortedBoxAxesM.length >= 2 ? sortedBoxAxesM[1] : null;
  const minBoxAxisM = sortedBoxAxesM.length ? sortedBoxAxesM[0] : null;

  let widthMm = null;
  let heightMm = null;
  let lengthMm = null;
  let diameterMm = null;
  let dimensionSource = "none";

  // Prefer Dimensions Pset first so arbitrary vendor Psets never hijack normalized dimensions
  const orderedPsetEntries = Array.from(psetGroups.entries()).sort(([a], [b]) => {
    const aDim = a.toLowerCase() === "dimensions" ? 0 : 1;
    const bDim = b.toLowerCase() === "dimensions" ? 0 : 1;
    return aDim - bDim;
  });

  for (const [, entries] of orderedPsetEntries) {
    for (const [propKey, propVal] of Object.entries(entries)) {
      const lower = propKey.trim().toLowerCase();
      if (widthMm === null && WIDTH_KEYS.has(lower)) {
        widthMm = parseDimensionToMm(propVal, { defaultUnit: "auto", referenceAxisM: midBoxAxisM });
      } else if (heightMm === null && HEIGHT_KEYS.has(lower)) {
        heightMm = parseDimensionToMm(propVal, { defaultUnit: "auto", referenceAxisM: minBoxAxisM });
      } else if (lengthMm === null && LENGTH_KEYS.has(lower)) {
        lengthMm = parseDimensionToMm(propVal, { defaultUnit: "auto", referenceAxisM: maxBoxAxisM });
      } else if (diameterMm === null && DIAMETER_KEYS.has(lower)) {
        diameterMm = parseDimensionToMm(propVal, { defaultUnit: "auto", referenceAxisM: midBoxAxisM });
      }
    }
  }

  if (widthMm !== null || heightMm !== null || lengthMm !== null || diameterMm !== null) {
    dimensionSource = "pset";
  } else if (sortedBoxAxesM.length === 3) {
    // Spec R4: Bounding-box fallback (smallest -> height, middle -> width, largest -> length)
    heightMm = minBoxAxisM * 1000;
    widthMm = midBoxAxisM * 1000;
    lengthMm = maxBoxAxisM * 1000;
    dimensionSource = "bbox";
  }

  const properties = {
    Identity: {
      "IFC Class": friendlyClass,
      Family: family,
      Type: typeName,
      Name: name || `${typeName} #${localId}`,
      Storey: resolvedStorey,
      Model: modelName,
      "Express ID": String(localId),
    },
    Dimensions: {},
  };
  if (globalId) properties.Identity.GlobalId = globalId;
  if (tagAttr) properties.Identity.Tag = tagAttr;

  const widthLabel = formatMmBucket(widthMm);
  const heightLabel = formatMmBucket(heightMm);
  const lengthLabel = formatMmBucket(lengthMm);
  const diameterLabel = formatMmBucket(diameterMm);

  if (widthLabel) properties.Dimensions.Width = widthLabel;
  if (heightLabel) properties.Dimensions.Height = heightLabel;
  if (lengthLabel) properties.Dimensions.Length = lengthLabel;
  if (diameterLabel) properties.Dimensions.Diameter = diameterLabel;
  if (Object.keys(properties.Dimensions).length === 0) {
    delete properties.Dimensions;
  }

  // Copy native Pset categories
  for (const [groupName, entries] of psetGroups.entries()) {
    if (groupName === "Identity" || groupName === "Dimensions") continue;
    const formatted = {};
    for (const [k, v] of Object.entries(entries)) {
      if (typeof v === "boolean") formatted[k] = v ? "Yes" : "No";
      else formatted[k] = String(v);
    }
    if (Object.keys(formatted).length > 0) {
      properties[groupName] = formatted;
    }
  }

  // Merge live overlay properties (e.g. CCP_TRAY_SYSTEM tag register fields)
  // Explicit empty/null overlay keys delete saved values so cleared tags never revive.
  if (extraProps && typeof extraProps === "object") {
    for (const [cat, entries] of Object.entries(extraProps)) {
      if (!entries || typeof entries !== "object") continue;
      if (!properties[cat]) properties[cat] = {};
      for (const [k, v] of Object.entries(entries)) {
        if (v !== undefined && v !== null && String(v).trim() !== "") {
          properties[cat][k] = String(v);
        } else if (v === "" || v === null) {
          delete properties[cat][k];
        }
      }
      if (Object.keys(properties[cat]).length === 0) {
        delete properties[cat];
      }
    }
  }

  return {
    key: makeElementKey(modelId, localId),
    modelId: String(modelId),
    modelName: String(modelName || modelId),
    localId: Number(localId),
    ifcClassUpper: rawCat,
    ifcClass: friendlyClass,
    family,
    typeName,
    name: name || `${typeName} #${localId}`,
    globalId,
    storey: resolvedStorey,
    dimensionsMm: {
      width: widthMm,
      height: heightMm,
      length: lengthMm,
      diameter: diameterMm,
    },
    dimensionSource,
    projectLengthUnit: String(projectLengthUnit || ""),
    boxSizeM: boxSizeM ? { x: boxSizeM.x, y: boxSizeM.y, z: boxSizeM.z } : null,
    properties,
    nativeProperties,
  };
}

function matchesQuickFilter(record, tokens) {
  if (!tokens.length) return true;
  const hay = [
    record.modelName,
    record.storey,
    record.ifcClass,
    record.family,
    record.typeName,
    record.name,
    record.globalId,
    record.localId,
    record.properties?.Dimensions?.Width,
    record.properties?.Dimensions?.Height,
    record.properties?.Dimensions?.Diameter,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

function parseFilterTokens(filterText) {
  return String(filterText || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Builds Navisworks `Standard` Selection Tree:
 * Model -> Storey -> IFC Class -> Family -> Type -> Instance
 */
export function buildStandardTree(records = [], { filterText = "" } = {}) {
  const tokens = parseFilterTokens(filterText);
  const filtered = tokens.length ? records.filter((r) => matchesQuickFilter(r, tokens)) : records;
  return buildHierarchicalTree(filtered, [
    { kind: "model", getKey: (r) => r.modelId, getLabel: (r) => r.modelName },
    { kind: "storey", getKey: (r) => r.storey, getLabel: (r) => r.storey },
    { kind: "category", getKey: (r) => r.ifcClass, getLabel: (r) => r.ifcClass },
    { kind: "family", getKey: (r) => r.family, getLabel: (r) => r.family },
    { kind: "type", getKey: (r) => r.typeName, getLabel: (r) => r.typeName },
    {
      kind: "instance",
      isLeaf: true,
      getKey: (r) => r.key,
      getLabel: (r) => `#${r.localId} · ${r.name}`,
    },
  ]);
}

/**
 * Builds Navisworks `Compact` Selection Tree:
 * Model -> Storey -> Family -> Type (omits individual element leaves for rapid group clicks).
 */
export function buildCompactTree(records = [], { filterText = "" } = {}) {
  const tokens = parseFilterTokens(filterText);
  const filtered = tokens.length ? records.filter((r) => matchesQuickFilter(r, tokens)) : records;
  return buildHierarchicalTree(filtered, [
    { kind: "model", getKey: (r) => r.modelId, getLabel: (r) => r.modelName },
    { kind: "storey", getKey: (r) => r.storey, getLabel: (r) => r.storey },
    { kind: "family", getKey: (r) => r.family, getLabel: (r) => r.family },
    { kind: "type", getKey: (r) => r.typeName, getLabel: (r) => r.typeName },
  ]);
}

function buildHierarchicalTree(records, levels, levelIdx = 0, parentId = "std") {
  if (levelIdx >= levels.length || records.length === 0) return [];
  const level = levels[levelIdx];

  if (level.isLeaf) {
    return [...records]
      .sort((a, b) => a.localId - b.localId)
      .map((rec) => ({
        id: `${parentId}/${rec.key}`,
        label: level.getLabel(rec),
        kind: level.kind,
        count: 1,
        elementKeys: [rec.key],
        children: [],
      }));
  }

  const groups = new Map();
  for (const rec of records) {
    const rawKey = String(level.getKey(rec) || "Unassigned");
    const label = String(level.getLabel(rec) || rawKey);
    if (!groups.has(rawKey)) {
      groups.set(rawKey, { rawKey, label, items: [] });
    }
    groups.get(rawKey).items.push(rec);
  }

  return Array.from(groups.values())
    .sort((a, b) => compareNatural(a.label, b.label))
    .map((grp) => {
      const nodeId = `${parentId}/${level.kind}:${grp.rawKey}`;
      return {
        id: nodeId,
        label: grp.label,
        kind: level.kind,
        count: grp.items.length,
        elementKeys: grp.items.map((r) => r.key),
        children: buildHierarchicalTree(grp.items, levels, levelIdx + 1, nodeId),
      };
    });
}

/**
 * Builds Navisworks `Properties` Selection Tree:
 * Category (Dimensions, Identity, Psets...) -> Property (Width, Family...) -> Value (200 mm, ...)
 */
export function buildPropertiesTree(records = [], { filterText = "" } = {}) {
  const tokens = parseFilterTokens(filterText);
  // Category -> Property -> Value -> Set<elementKey>
  const catMap = new Map();

  for (const rec of records) {
    const propsObj = rec.properties || {};
    for (const [catName, entries] of Object.entries(propsObj)) {
      if (!entries || typeof entries !== "object") continue;
      for (const [propName, propVal] of Object.entries(entries)) {
        // Skip unique per-instance IDs in Properties tree so it stays concise & high-signal
        if (catName === "Identity" && (propName === "Express ID" || propName === "GlobalId" || propName === "Name")) {
          continue;
        }
        const valStr = String(propVal ?? "").trim();
        if (!valStr) continue;

        if (tokens.length > 0) {
          const hay = `${catName} ${propName} ${valStr}`.toLowerCase();
          if (!tokens.every((t) => hay.includes(t))) continue;
        }

        if (!catMap.has(catName)) catMap.set(catName, new Map());
        const propMap = catMap.get(catName);
        if (!propMap.has(propName)) propMap.set(propName, new Map());
        const valMap = propMap.get(propName);
        if (!valMap.has(valStr)) valMap.set(valStr, []);
        valMap.get(valStr).push(rec.key);
      }
    }
  }

  // Pin Dimensions & Identity first, sort remaining Pset categories naturally
  const pinnedOrder = ["Dimensions", "Identity", "CCP_TRAY_SYSTEM"];
  const catNames = Array.from(catMap.keys()).sort((a, b) => {
    const ia = pinnedOrder.indexOf(a);
    const ib = pinnedOrder.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return compareNatural(a, b);
  });

  return catNames.map((catName) => {
    const propMap = catMap.get(catName);
    const catKeys = new Set();
    const propNodes = Array.from(propMap.keys())
      .sort(compareNatural)
      .map((propName) => {
        const valMap = propMap.get(propName);
        const propKeys = new Set();
        const valNodes = Array.from(valMap.entries())
          .sort((a, b) => compareNatural(a[0], b[0]))
          .map(([valLabel, keys]) => {
            const uniqueKeys = Array.from(new Set(keys));
            uniqueKeys.forEach((k) => {
              propKeys.add(k);
              catKeys.add(k);
            });
            return {
              id: `prop/${catName}/${propName}/${valLabel}`,
              label: valLabel,
              kind: "property-value",
              category: catName,
              property: propName,
              value: valLabel,
              count: uniqueKeys.length,
              elementKeys: uniqueKeys,
              children: [],
            };
          });
        return {
          id: `prop/${catName}/${propName}`,
          label: propName,
          kind: "property-name",
          category: catName,
          property: propName,
          count: propKeys.size,
          elementKeys: Array.from(propKeys),
          children: valNodes,
        };
      });

    return {
      id: `prop/${catName}`,
      label: catName,
      kind: "property-category",
      category: catName,
      count: catKeys.size,
      elementKeys: Array.from(catKeys),
      children: propNodes,
    };
  });
}

/**
 * Builds Navisworks `Sets` Selection Tree from saved Selection Sets & dynamic Search Sets.
 */
export function buildSetsTree(savedSets = [], records = [], { modelMapping = null } = {}) {
  const selectableRecords = (records || []).filter(isSelectableElementRecord);
  const validKeys = new Set(selectableRecords.map((r) => r.key));
  return (savedSets || []).map((setDef) => {
    let matchedKeys = [];
    let unresolvedMembers = [];
    let ambiguousModels = [];
    const def = setDef?.definition && typeof setDef.definition === "object" ? setDef.definition : null;

    if (setDef.kind === "search") {
      const rules = Array.isArray(def?.rules) ? def.rules : Array.isArray(setDef.rules) ? setDef.rules : [];
      const filterText = def?.filterText ?? setDef.filterText ?? "";
      const scopeKeys = def?.scopeKeys ?? setDef.scopeKeys ?? null;
      const toleranceMm = def?.toleranceMm ?? setDef.toleranceMm ?? 1.0;
      const matchCase = Boolean(def?.matchCase ?? setDef.matchCase);
      matchedKeys = evaluateFindItemsQuery({
        records: selectableRecords,
        scopeKeys,
        rules,
        toleranceMm,
        matchCase,
        filterText,
      }).map((r) => r.key);
    } else if (Array.isArray(def?.members)) {
      const resolved = resolveSelectionSetMembers(def.members, selectableRecords, { modelMapping });
      matchedKeys = resolved.resolvedKeys;
      unresolvedMembers = resolved.unresolvedMembers;
      ambiguousModels = resolved.ambiguousModels;
    } else if (Array.isArray(setDef.elementKeys)) {
      matchedKeys = setDef.elementKeys.filter((k) => validKeys.has(k));
    }

    return {
      id: `set/${setDef.id}`,
      setId: setDef.id,
      label: setDef.name || "Unnamed Set",
      kind: setDef.kind === "search" ? "search-set" : "selection-set",
      revision: Number(setDef.revision) || 1,
      count: matchedKeys.length,
      elementKeys: matchedKeys,
      unresolvedMembers,
      ambiguousModels,
      children: [],
    };
  });
}

export function getNumericDimensionMmForRecord(record, category, property) {
  const propLower = String(property || "").trim().toLowerCase();
  const catLower = String(category || "").trim().toLowerCase();
  if (catLower === "dimensions" || catLower === "" || catLower === "*") {
    if (propLower === "width" || WIDTH_KEYS.has(propLower)) return record.dimensionsMm?.width ?? null;
    if (propLower === "height" || HEIGHT_KEYS.has(propLower)) return record.dimensionsMm?.height ?? null;
    if (propLower === "length" || LENGTH_KEYS.has(propLower)) return record.dimensionsMm?.length ?? null;
    if (propLower === "diameter" || DIAMETER_KEYS.has(propLower)) return record.dimensionsMm?.diameter ?? null;
  }
  return null;
}

export function lookupRawPropertyStrings(record, category, property, matchCase) {
  const propsObj = record.properties || {};
  const catQuery = String(category || "").trim();
  const propQuery = String(property || "").trim();
  const norm = (s) => (matchCase ? String(s) : String(s).toLowerCase());

  const catEntries = [];
  if (!catQuery || catQuery === "*") {
    for (const entries of Object.values(propsObj)) {
      if (entries) catEntries.push(entries);
    }
  } else {
    for (const [cName, entries] of Object.entries(propsObj)) {
      if (norm(cName) === norm(catQuery) && entries) {
        catEntries.push(entries);
      }
    }
  }

  const values = [];
  for (const entries of catEntries) {
    if (!propQuery || propQuery === "*") {
      for (const v of Object.values(entries)) values.push(String(v));
    } else {
      for (const [pName, v] of Object.entries(entries)) {
        if (norm(pName) === norm(propQuery)) {
          values.push(String(v));
        }
      }
    }
  }
  return values;
}

export function evaluateSingleFindRule(
  record,
  rule,
  { toleranceMm = 1.0, matchCase = false } = {},
) {
  const category = String(rule?.category ?? "").trim();
  const property = String(rule?.property ?? "").trim();
  const condition = String(rule?.condition || "=").trim().toLowerCase();
  const targetRaw = String(rule?.value ?? "").trim();
  const normStr = (s) => (matchCase ? String(s) : String(s).toLowerCase());

  // Structured or non-wildcard field resolution through the single centralized resolver
  const isWildcard = !property || property === "*" || (!rule?.namespace && (!category || category === "*"));
  if (!isWildcard) {
    const ref = normalizeFieldRef(rule);
    const resolved = resolveFieldValuesForRecord(record, ref);
    const items = resolved.items || [];
    const isDefined = items.length > 0;

    if (condition === "defined" || condition === "populated") return isDefined;
    if (condition === "undefined" || condition === "empty") return !isDefined;
    if (!isDefined) return condition === "!=";

    if (resolved.kind === "length" && condition !== "contains") {
      const targetMm =
        ref.namespace === "dimensions"
          ? parseDimensionToMm(targetRaw, { defaultUnit: "mm" })
          : parseNativeLengthFilterToMm(targetRaw);
      if (targetMm !== null) {
        const tol = Math.max(0, Number(toleranceMm) || 0);
        const lengthItems = items.filter((it) => it.lengthMm !== null && Number.isFinite(it.lengthMm));
        if (lengthItems.length > 0) {
          switch (condition) {
            case "=":
              return lengthItems.some((it) => Math.abs(it.lengthMm - targetMm) <= tol);
            case "!=":
              return lengthItems.every((it) => Math.abs(it.lengthMm - targetMm) > tol);
            case ">":
              return lengthItems.some((it) => it.lengthMm > targetMm + tol);
            case ">=":
              return lengthItems.some((it) => it.lengthMm >= targetMm - tol);
            case "<":
              return lengthItems.some((it) => it.lengthMm < targetMm - tol);
            case "<=":
              return lengthItems.some((it) => it.lengthMm <= targetMm + tol);
          }
        }
      }
    }

    if (
      (resolved.kind === "angle" || resolved.kind === "volume" || resolved.kind === "area" || resolved.kind === "number") &&
      condition !== "contains"
    ) {
      const tNum = parseTypedNumericFilter(targetRaw, resolved.kind);
      if (tNum !== null) {
        const numItems = items.filter((it) => it.numericValue !== null && Number.isFinite(it.numericValue));
        if (numItems.length > 0) {
          const eps = 1e-5;
          switch (condition) {
            case "=":
              return numItems.some((it) => Math.abs(it.numericValue - tNum) <= eps);
            case "!=":
              return numItems.every((it) => Math.abs(it.numericValue - tNum) > eps);
            case ">":
              return numItems.some((it) => it.numericValue > tNum + eps);
            case ">=":
              return numItems.some((it) => it.numericValue >= tNum - eps);
            case "<":
              return numItems.some((it) => it.numericValue < tNum - eps);
            case "<=":
              return numItems.some((it) => it.numericValue <= tNum + eps);
          }
        }
      } else if ([">", ">=", "<", "<="].includes(condition)) {
        return false;
      }
    }

    const targetNorm = normStr(targetRaw);
    if (condition === "=") return items.some((it) => normStr(it.label) === targetNorm);
    if (condition === "!=") return items.every((it) => normStr(it.label) !== targetNorm);
    if (condition === "contains") return items.some((it) => normStr(it.label).includes(targetNorm));
    return false;
  }

  // Legacy wildcard category/property search path
  const rawValues = lookupRawPropertyStrings(record, category, property, matchCase);
  const actualDimMm = getNumericDimensionMmForRecord(record, category, property);
  const isDefined = rawValues.length > 0 || actualDimMm !== null;

  if (condition === "defined" || condition === "populated") return isDefined;
  if (condition === "undefined" || condition === "empty") return !isDefined;
  if (!isDefined) return condition === "!=";

  if (actualDimMm !== null && condition !== "contains") {
    const targetMm = parseDimensionToMm(targetRaw, { defaultUnit: "mm" });
    if (targetMm !== null) {
      const tol = Math.max(0, Number(toleranceMm) || 0);
      switch (condition) {
        case "=":
          return Math.abs(actualDimMm - targetMm) <= tol;
        case "!=":
          return Math.abs(actualDimMm - targetMm) > tol;
        case ">":
          return actualDimMm > targetMm + tol;
        case ">=":
          return actualDimMm >= targetMm - tol;
        case "<":
          return actualDimMm < targetMm - tol;
        case "<=":
          return actualDimMm <= targetMm + tol;
      }
    }
  }

  const targetNorm = normStr(targetRaw);
  if (condition === "=") return rawValues.some((v) => normStr(v) === targetNorm);
  if (condition === "!=") return rawValues.every((v) => normStr(v) !== targetNorm);
  if (condition === "contains") return rawValues.some((v) => normStr(v).includes(targetNorm));
  return false;
}

/**
 * Evaluates a Navisworks `Find Items` query across indexed records.
 */
export function evaluateFindItemsQuery({
  records = [],
  scopeKeys = null,
  rules = [],
  toleranceMm = 1.0,
  matchCase = false,
  filterText = "",
} = {}) {
  const activeRules = (rules || []).filter(
    (r) =>
      r &&
      (r.condition === "defined" ||
        r.condition === "undefined" ||
        r.condition === "populated" ||
        r.condition === "empty" ||
        String(r.value ?? "").trim() !== ""),
  );

  const trimmedFilter = String(filterText || "").trim();
  const scopeSet =
    scopeKeys instanceof Set
      ? scopeKeys
      : Array.isArray(scopeKeys) && scopeKeys.length > 0
        ? new Set(scopeKeys)
        : null;

  return (records || []).filter((rec) => {
    if (!isSelectableElementRecord(rec)) return false;
    if (scopeSet && !scopeSet.has(rec.key)) return false;
    if (trimmedFilter && !matchesQuickSearchRecord(rec, trimmedFilter)) return false;
    if (activeRules.length === 0) return Boolean(scopeSet || trimmedFilter);

    let acc = evaluateSingleFindRule(rec, activeRules[0], { toleranceMm, matchCase });
    for (let i = 1; i < activeRules.length; i++) {
      const rule = activeRules[i];
      const op = String(rule.op || "AND").trim().toUpperCase();
      const res = evaluateSingleFindRule(rec, rule, { toleranceMm, matchCase });
      acc = op === "OR" ? acc || res : acc && res;
    }
    return acc;
  });
}

/**
 * Extracts schema catalog (`categories -> properties -> distinctValues`) from indexed records
 * so `Find Items` dropdowns autocomplete identically to Navisworks.
 */
export function buildPropertyCatalog(records = []) {
  const catalog = new Map();

  for (const rec of records) {
    for (const [cat, entries] of Object.entries(rec.properties || {})) {
      if (!entries || typeof entries !== "object") continue;
      if (!catalog.has(cat)) catalog.set(cat, new Map());
      const pMap = catalog.get(cat);
      for (const [prop, val] of Object.entries(entries)) {
        if (!pMap.has(prop)) pMap.set(prop, new Set());
        const set = pMap.get(prop);
        if (set.size < 250 && val !== undefined && val !== null && String(val).trim() !== "") {
          set.add(String(val));
        }
      }
    }
  }

  const pinned = ["Identity", "Dimensions", "CCP_TRAY_SYSTEM"];
  const sortedCats = Array.from(catalog.keys()).sort((a, b) => {
    const ia = pinned.indexOf(a);
    const ib = pinned.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return compareNatural(a, b);
  });

  const out = {};
  for (const cat of sortedCats) {
    const pMap = catalog.get(cat);
    out[cat] = {};
    for (const prop of Array.from(pMap.keys()).sort(compareNatural)) {
      out[cat][prop] = Array.from(pMap.get(prop)).sort(compareNatural);
    }
  }
  return out;
}

/**
 * Builds Navisworks `Select Same` one-click presets for a selected anchor element.
 */
export function computeSelectSamePresets(
  anchor,
  records = [],
  { toleranceMm = 1.0 } = {},
) {
  if (!anchor) return [];
  const presets = [];

  const addPreset = (id, label, rules) => {
    const matches = evaluateFindItemsQuery({ records, rules, toleranceMm });
    if (matches.length > 0) {
      presets.push({
        id,
        label,
        count: matches.length,
        rules,
        elementKeys: matches.map((m) => m.key),
      });
    }
  };

  // 1. Same Family & Width (Primary MEP workflow requested by user!)
  if (anchor.family && anchor.dimensionsMm?.width != null) {
    const wLabel = formatMmBucket(anchor.dimensionsMm.width);
    addPreset(
      "same-family-width",
      `Same Family & Width (${anchor.family} · ${wLabel})`,
      [
        { op: "AND", category: "Identity", property: "Family", condition: "=", value: anchor.family },
        { op: "AND", category: "Dimensions", property: "Width", condition: "=", value: wLabel },
      ],
    );
  }

  // 2. Same Family & W x H Size
  if (
    anchor.family &&
    anchor.dimensionsMm?.width != null &&
    anchor.dimensionsMm?.height != null
  ) {
    const wLabel = formatMmBucket(anchor.dimensionsMm.width);
    const hLabel = formatMmBucket(anchor.dimensionsMm.height);
    addPreset(
      "same-family-size",
      `Same Family & Size (${wLabel} × ${hLabel})`,
      [
        { op: "AND", category: "Identity", property: "Family", condition: "=", value: anchor.family },
        { op: "AND", category: "Dimensions", property: "Width", condition: "=", value: wLabel },
        { op: "AND", category: "Dimensions", property: "Height", condition: "=", value: hLabel },
      ],
    );
  }

  // 3. Same Family & Diameter (Conduits / Pipes)
  if (anchor.family && anchor.dimensionsMm?.diameter != null) {
    const dLabel = formatMmBucket(anchor.dimensionsMm.diameter);
    addPreset(
      "same-family-diameter",
      `Same Family & Diameter (${anchor.family} · ${dLabel})`,
      [
        { op: "AND", category: "Identity", property: "Family", condition: "=", value: anchor.family },
        { op: "AND", category: "Dimensions", property: "Diameter", condition: "=", value: dLabel },
      ],
    );
  }

  // 4. Same Family (All Sizes)
  if (anchor.family) {
    addPreset("same-family", `Same Family (${anchor.family})`, [
      { op: "AND", category: "Identity", property: "Family", condition: "=", value: anchor.family },
    ]);
  }

  // 5. Same Family & Type
  if (anchor.family && anchor.typeName && anchor.typeName !== anchor.family) {
    addPreset("same-type", `Same Type (${anchor.family} : ${anchor.typeName})`, [
      { op: "AND", category: "Identity", property: "Family", condition: "=", value: anchor.family },
      { op: "AND", category: "Identity", property: "Type", condition: "=", value: anchor.typeName },
    ]);
  }

  // 6. Same Width (Across All Families)
  if (anchor.dimensionsMm?.width != null) {
    const wLabel = formatMmBucket(anchor.dimensionsMm.width);
    addPreset("same-width-all", `Same Width — All Families (${wLabel})`, [
      { op: "AND", category: "Dimensions", property: "Width", condition: "=", value: wLabel },
    ]);
  }

  // 7. Same IFC Class
  if (anchor.ifcClass) {
    addPreset("same-ifc-class", `Same IFC Class (${anchor.ifcClass})`, [
      { op: "AND", category: "Identity", property: "IFC Class", condition: "=", value: anchor.ifcClass },
    ]);
  }

  // 8. Same Level / Storey
  if (anchor.storey) {
    addPreset("same-storey", `Same Storey (${anchor.storey})`, [
      { op: "AND", category: "Identity", property: "Storey", condition: "=", value: anchor.storey },
    ]);
  }

  return presets;
}
