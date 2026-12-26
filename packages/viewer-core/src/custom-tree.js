// packages/viewer-core/src/custom-tree.js
// Pure Custom Selection Tree query evaluator, multi-level grouping builder, and
// dependent value suggester. Zero DOM / Three.js dependencies.

import {
  makeElementKey,
  parseDimensionToMm,
  evaluateFindItemsQuery,
  isSelectableElementRecord,
} from "./navisworks-query.js";
import {
  normalizeFieldRef,
  encodeFieldRef,
  resolveFieldValuesForRecord,
  parseNativeLengthFilterToMm,
  parseTypedNumericFilter,
} from "./native-property-resolver.js";

const MISSING_SENTINEL = "__MISSING__";
const NUMERIC_CONDITIONS = new Set([">", ">=", "<", "<="]);
const ALLOWED_CONDITIONS = new Set(["=", "contains", ">", ">=", "<", "<=", "empty", "populated"]);
const NORMALIZED_DIM_PROPS = new Set(["width", "height", "length", "diameter"]);

function compareNatural(a, b) {
  return String(a ?? "").localeCompare(String(b ?? ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

/**
 * Returns true strictly for normalized viewer Dimensions (Width/Height/Length/Diameter),
 * never for arbitrary native properties in a Dimensions or Vendor Pset.
 */
export function isDimensionField(category, property, namespace = "") {
  const ref = normalizeFieldRef({ namespace, category, property });
  return ref.namespace === "dimensions" && NORMALIZED_DIM_PROPS.has(ref.property.toLowerCase());
}

/**
 * Infers the measurement kind for a field across visible records.
 */
function inferFieldKind(records, ref) {
  if (ref.namespace === "dimensions") return "length";
  if (ref.namespace === "identity" || ref.namespace === "engineering") return "text";
  for (const rec of records || []) {
    const resolved = resolveFieldValuesForRecord(rec, ref);
    if (resolved.items.length > 0) {
      return resolved.kind || "text";
    }
  }
  return "text";
}

/**
 * Resolves usable populated values for a field on a record via the centralized resolver.
 * Empty = missing, null, undefined, blank, or whitespace-only. Numeric 0 and boolean false are populated.
 */
export function resolveCustomFieldEntries(record, field) {
  const resolved = resolveFieldValuesForRecord(record, field);
  return (resolved.items || []).map((item) => ({
    normKey: item.normKey,
    label: item.label,
    dimMm: item.lengthMm ?? null,
    numericValue: item.numericValue ?? null,
    kind: resolved.kind,
  }));
}

function matchesQuickFilter(record, tokens) {
  if (!tokens.length) return true;
  const ccp = record?.properties?.CCP_TRAY_SYSTEM || {};
  const haystack = [
    record?.name,
    record?.ifcClass,
    record?.family,
    record?.typeName,
    record?.modelName,
    record?.modelId,
    record?.storey,
    String(record?.localId ?? ""),
    ccp["UNIQUE TAG"],
    ccp["SYSTEM TAG"],
    ccp.PLANO,
    ccp.SUB_TIPO,
    ccp["ESC/ACC"],
    ccp.TENSION,
    ccp.REV,
    ccp["TIPO DE MATERIAL"],
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  for (const tok of tokens) {
    if (!haystack.includes(tok)) return false;
  }
  return true;
}

function validateAndClassifyRules(rules = [], records = []) {
  const issues = [];
  const activeFindRules = [];
  const activePresenceRules = [];

  for (let i = 0; i < (rules || []).length; i++) {
    const r = rules[i];
    if (!r || typeof r !== "object") continue;
    const ref = normalizeFieldRef(r);
    const condition = String(r.condition ?? "=").trim().toLowerCase();
    const value = String(r.value ?? "").trim();

    // Completely unused row is inert
    if (!ref.category && !ref.property && !value && condition !== "empty" && condition !== "populated") {
      continue;
    }
    if (!ref.property) {
      issues.push(`Filter #${i + 1}: select a property.`);
      continue;
    }
    if (!ALLOWED_CONDITIONS.has(condition)) {
      issues.push(`Filter #${i + 1}: unsupported condition "${condition}".`);
      continue;
    }
    if (condition === "empty" || condition === "populated") {
      activePresenceRules.push({ ...ref, condition });
      continue;
    }
    // Property selected with empty value -> incomplete unless user explicitly marked unused
    if (!value) {
      if (r.allowEmptyInert) continue;
      issues.push(`Filter #${i + 1} (${ref.property}): enter a value or choose "is empty".`);
      continue;
    }

    const kind = inferFieldKind(records, ref);
    if (kind === "length" && condition !== "contains") {
      const parsedMm =
        ref.namespace === "dimensions"
          ? parseDimensionToMm(value, { defaultUnit: "mm" })
          : parseNativeLengthFilterToMm(value);
      if (parsedMm === null) {
        issues.push(`Filter #${i + 1} (${ref.property}): invalid length "${value}" (use mm, cm, m, in, or ft).`);
        continue;
      }
    } else if (NUMERIC_CONDITIONS.has(condition)) {
      if (kind === "text" || kind === "boolean") {
        issues.push(`Filter #${i + 1} (${ref.property}): "${condition}" requires a numeric or length field.`);
        continue;
      }
      const n = parseTypedNumericFilter(value, kind);
      if (n === null) {
        issues.push(`Filter #${i + 1} (${ref.property}): numeric value required for "${condition}".`);
        continue;
      }
    }

    activeFindRules.push({ op: "AND", ...ref, condition, value });
  }

  return { issues, activeFindRules, activePresenceRules };
}

function filterRecordsByRules(records, { activeFindRules, activePresenceRules, filterText = "", toleranceMm = 1.0 }) {
  // Deduplicate input records by record.key and enforce shared selectable-element policy
  const uniqueMap = new Map();
  for (const rec of records || []) {
    if (!rec || !isSelectableElementRecord(rec)) continue;
    const key = rec.key || makeElementKey(rec.modelId, rec.localId);
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, rec.key ? rec : { ...rec, key });
    }
  }
  let matched = Array.from(uniqueMap.values());

  // With zero active find rules, pass entire visible record set through
  if (activeFindRules.length > 0) {
    matched = evaluateFindItemsQuery({
      records: matched,
      rules: activeFindRules,
      toleranceMm,
      matchCase: false,
    });
  }

  if (activePresenceRules.length > 0) {
    matched = matched.filter((rec) => {
      for (const pr of activePresenceRules) {
        const populated = resolveFieldValuesForRecord(rec, pr).items.length > 0;
        if (pr.condition === "empty" && populated) return false;
        if (pr.condition === "populated" && !populated) return false;
      }
      return true;
    });
  }

  const tokens = String(filterText || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length > 0) {
    matched = matched.filter((rec) => matchesQuickFilter(rec, tokens));
  }

  return matched;
}

function makeLeafNode(record, pathPrefix) {
  const ccp = record?.properties?.CCP_TRAY_SYSTEM || {};
  const uniqueTag = String(ccp["UNIQUE TAG"] || "").trim();
  const baseLabel = uniqueTag || record?.name || record?.ifcClass || `Element #${record?.localId}`;
  const modelLabel = record?.modelName || record?.modelId || "";
  const label = modelLabel ? `${baseLabel} · ${modelLabel} #${record.localId}` : `${baseLabel} #${record.localId}`;
  return {
    id: `${pathPrefix}/el:${record.key}`,
    label,
    kind: "instance",
    count: 1,
    elementKeys: [record.key],
    children: [],
  };
}

function buildGroupedNodes(records, groupBy, level = 0, pathPrefix = "custom") {
  if (level >= groupBy.length) {
    return records
      .slice()
      .sort((a, b) => compareNatural(a.name || a.key, b.name || b.key))
      .map((rec) => makeLeafNode(rec, pathPrefix));
  }

  const field = groupBy[level];
  const fieldId = `${level}:${encodeFieldRef(field)}`;
  const buckets = new Map(); // normKey -> { normKey, label, dimMm, numericValue, isMissing, records: Map<key, rec> }

  for (const rec of records) {
    const entries = resolveCustomFieldEntries(rec, field);
    if (entries.length === 0) {
      let b = buckets.get(MISSING_SENTINEL);
      if (!b) {
        b = { normKey: MISSING_SENTINEL, label: "Unassigned", dimMm: null, numericValue: null, isMissing: true, records: new Map() };
        buckets.set(MISSING_SENTINEL, b);
      }
      b.records.set(rec.key, rec);
    } else {
      for (const entry of entries) {
        let b = buckets.get(entry.normKey);
        if (!b) {
          b = {
            normKey: entry.normKey,
            label: entry.label,
            dimMm: entry.dimMm,
            numericValue: entry.numericValue,
            isMissing: false,
            records: new Map(),
          };
          buckets.set(entry.normKey, b);
        }
        b.records.set(rec.key, rec);
      }
    }
  }

  const sortedBuckets = Array.from(buckets.values()).sort((a, b) => {
    if (a.isMissing !== b.isMissing) return a.isMissing ? 1 : -1;
    if (a.dimMm !== null && b.dimMm !== null && a.dimMm !== b.dimMm) return a.dimMm - b.dimMm;
    if (a.numericValue !== null && b.numericValue !== null && a.numericValue !== b.numericValue) {
      return a.numericValue - b.numericValue;
    }
    return compareNatural(a.label, b.label);
  });

  return sortedBuckets.map((b) => {
    const nodeId = `${pathPrefix}/${fieldId}=${b.normKey}`;
    const bucketRecords = Array.from(b.records.values());
    const children = buildGroupedNodes(bucketRecords, groupBy, level + 1, nodeId);
    // Parent elementKeys = deduplicated union of descendant keys
    const unionKeys = new Set();
    for (const ch of children) {
      for (const k of ch.elementKeys || []) unionKeys.add(k);
    }
    const elementKeys = unionKeys.size > 0 ? Array.from(unionKeys) : Array.from(b.records.keys());
    return {
      id: nodeId,
      label: b.label,
      kind: "property-value",
      namespace: field.namespace,
      origin: field.origin,
      category: field.category,
      property: field.property,
      isMissingBucket: b.isMissing,
      count: elementKeys.length,
      elementKeys,
      children,
    };
  });
}

/**
 * Pure Custom Selection Tree builder.
 */
export function buildCustomTree(
  records = [],
  query = {},
  { revision = 0, indexing = false, toleranceMm = 1.0 } = {},
) {
  const rules = Array.isArray(query?.rules) ? query.rules : [];
  const rawGroupBy = Array.isArray(query?.groupBy) ? query.groupBy : [];
  const filterText = String(query?.filterText ?? "");

  // Deduplicate groupBy up to 3 distinct levels using collision-free encoded field refs
  const groupBy = [];
  const seenGroup = new Set();
  for (const g of rawGroupBy) {
    if (!g || !g.property) continue;
    const ref = normalizeFieldRef(g);
    const sig = encodeFieldRef(ref);
    if (seenGroup.has(sig)) continue;
    seenGroup.add(sig);
    groupBy.push(ref);
    if (groupBy.length >= 3) break;
  }

  const { issues, activeFindRules, activePresenceRules } = validateAndClassifyRules(rules, records);
  if (issues.length > 0) {
    return {
      revision,
      nodes: [],
      matchKeys: [],
      issues,
      indexing: Boolean(indexing),
    };
  }

  const matched = filterRecordsByRules(records, {
    activeFindRules,
    activePresenceRules,
    filterText,
    toleranceMm,
  });

  const matchKeys = matched.map((r) => r.key);
  const nodes = buildGroupedNodes(matched, groupBy, 0, "custom");

  return {
    revision,
    nodes,
    matchKeys,
    issues: [],
    indexing: Boolean(indexing),
  };
}

/**
 * Computes dependent value suggestions for a given rule row from records satisfying all other rules + filterText.
 */
export function suggestCustomFieldValues(
  records = [],
  { targetRuleIndex = -1, rules = [], filterText = "", limit = 100, toleranceMm = 1.0 } = {},
) {
  const target = rules?.[targetRuleIndex];
  if (!target || !target.property) return [];

  const otherRules = (rules || [])
    .filter((_, idx) => idx !== targetRuleIndex)
    .map((r) => ({ ...r, allowEmptyInert: true }));
  const { issues, activeFindRules, activePresenceRules } = validateAndClassifyRules(otherRules, records);
  if (issues.length > 0) return [];

  const matched = filterRecordsByRules(records, {
    activeFindRules,
    activePresenceRules,
    filterText,
    toleranceMm,
  });

  const byNorm = new Map();
  for (const rec of matched) {
    for (const entry of resolveCustomFieldEntries(rec, target)) {
      if (!byNorm.has(entry.normKey)) {
        byNorm.set(entry.normKey, entry);
        if (byNorm.size >= limit) break;
      }
    }
    if (byNorm.size >= limit) break;
  }

  return Array.from(byNorm.values())
    .sort((a, b) => {
      if (a.dimMm !== null && b.dimMm !== null && a.dimMm !== b.dimMm) return a.dimMm - b.dimMm;
      if (a.numericValue !== null && b.numericValue !== null && a.numericValue !== b.numericValue) {
        return a.numericValue - b.numericValue;
      }
      return compareNatural(a.label, b.label);
    })
    .map((e) => e.label);
}
