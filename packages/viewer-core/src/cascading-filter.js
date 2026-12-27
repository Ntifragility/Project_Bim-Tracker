// packages/viewer-core/src/cascading-filter.js
// Pure, deterministic cascading filter engine for dynamic Find Tags.
// Reuses the shared selectable-element policy, field resolver, and custom field catalog.
// Zero DOM, zero network calls.

import {
  isSelectableElementRecord,
  matchesQuickSearchRecord,
} from "./navisworks-query.js";
import {
  encodeFieldRef,
  decodeFieldRef,
  resolveFieldValuesForRecord,
} from "./native-property-resolver.js";
import { SAVED_SET_SCHEMA_VERSION } from "./saved-sets-repository.js";

export const CASCADING_ALL = "";
export const CASCADING_ASSIGNED = "__ASSIGNED__";
export const CASCADING_UNASSIGNED = "__UNASSIGNED__";
export const MAX_FIND_TAGS_ROWS = 5;

export const UNIQUE_TAG_FIELD = Object.freeze({
  namespace: "engineering",
  origin: "effective",
  category: "CCP_TRAY_SYSTEM",
  property: "CCP_Tag_Unico",
});
export const UNIQUE_TAG_FIELD_ID = encodeFieldRef(UNIQUE_TAG_FIELD);

export const DEFAULT_FIND_TAGS_ROWS = [
  {
    id: "row-plano",
    field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "Plano" },
    value: CASCADING_ALL,
  },
  {
    id: "row-sub-tipo",
    field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SubTipo" },
    value: CASCADING_ALL,
  },
];

function isUniqueTagField(field, fieldId) {
  if (fieldId && fieldId === UNIQUE_TAG_FIELD_ID) return true;
  if (!field) return false;
  const prop = String(field.property || "").trim().toUpperCase();
  const cat = String(field.category || "").trim().toUpperCase();
  return (
    (prop === "CCP_TAG_UNICO" || prop === "UNIQUE TAG" || prop === "ELEMENTTAG") &&
    (cat === "CCP_TRAY_SYSTEM" || field.namespace === "engineering")
  );
}

function formatOriginTag(field) {
  if (!field) return "";
  if (field.namespace === "dimensions" || field.origin === "normalized") return "Norm";
  if (field.origin === "instance") return "Inst";
  if (field.origin === "type") return "Type";
  if (field.namespace === "engineering") return "Eng";
  if (field.namespace === "identity") return "Core";
  return field.origin || "";
}

/**
 * Derives ordered Find Tags Search result columns directly from `normalizedRows`.
 * - Column 0 is always `TAG UNICO` (identity).
 * - Appends each distinct selected property in cascade order (even when set to All).
 * - Deduplicates by canonical `encodeFieldRef` ID and never duplicates UNIQUE TAG.
 * - Disambiguates columns sharing the same property name using category and origin.
 */
export function deriveFindTagsColumns(normalizedRows = []) {
  const identityCol = {
    colId: UNIQUE_TAG_FIELD_ID,
    isIdentity: true,
    field: { ...UNIQUE_TAG_FIELD },
    label: "TAG UNICO",
    fullLabel: "TAG UNICO · CCP_TRAY_SYSTEM",
    minWidth: 96,
    defaultFlex: 1.25,
  };

  const seenIds = new Set([UNIQUE_TAG_FIELD_ID]);
  const dynamicCols = [];

  for (const row of normalizedRows || []) {
    const field = row?.field || (row?.fieldId ? decodeFieldRef(row.fieldId) : null);
    if (!field || (!field.property && !field.category)) continue;
    const colId = encodeFieldRef(field);
    if (isUniqueTagField(field, colId) || seenIds.has(colId)) continue;
    seenIds.add(colId);

    const propName = String(field.property || field.category || "").trim();
    const catName = String(field.category || "").trim();
    const originTag = formatOriginTag(field);
    const fullLabel = originTag
      ? `${propName} · ${catName} (${originTag})`
      : catName ? `${propName} · ${catName}` : propName;

    dynamicCols.push({
      colId,
      isIdentity: false,
      field: {
        namespace: field.namespace || "",
        origin: field.origin || "",
        category: catName,
        property: propName,
      },
      propKey: propName.toLowerCase(),
      label: propName,
      fullLabel,
      minWidth: 80,
      defaultFlex: 1,
    });
  }

  // Disambiguate columns that share the same property name
  const nameCounts = new Map();
  for (const c of dynamicCols) {
    nameCounts.set(c.propKey, (nameCounts.get(c.propKey) || 0) + 1);
  }
  for (const c of dynamicCols) {
    if ((nameCounts.get(c.propKey) || 0) > 1) {
      const originTag = formatOriginTag(c.field);
      const parts = [c.field.property];
      if (c.field.category && c.field.category !== c.field.property) parts.push(c.field.category);
      if (originTag) parts.push(originTag);
      c.label = parts.join(" · ");
    }
    delete c.propKey;
  }

  return [identityCol, ...dynamicCols];
}

/**
 * Formats the display string for a single Find Tags Search table cell using the
 * exact same field resolver as `evaluateCascadingFilter`.
 * Preserves `0` and `false`, joins multiple distinct values with `, `, and returns
 * `"-"` for missing/blank values.
 */
export function formatCascadingCellValue(record, column, fallbackItem = null) {
  if (column?.isIdentity) {
    const eng = record?.properties?.CCP_TRAY_SYSTEM || {};
    const tag = String(
      fallbackItem?.elementTag ||
      eng.CCP_Tag_Unico ||
      eng["UNIQUE TAG"] ||
      eng.ElementTag ||
      ""
    ).trim();
    if (tag) return tag;
    const localId = record?.localId ?? fallbackItem?.localId;
    return localId !== undefined && localId !== null ? `#${localId}` : "-";
  }

  const fieldRef = column?.field || (column?.colId ? decodeFieldRef(column.colId) : null);
  if (record && fieldRef) {
    const vals = extractComparableStrings(record, fieldRef);
    if (vals.length > 0) {
      return Array.from(new Set(vals)).join(", ");
    }
    return "-";
  }

  if (fallbackItem && fieldRef) {
    const prop = String(fieldRef.property || "").trim().toUpperCase();
    let raw = "";
    if (prop === "PLANO") raw = fallbackItem.plano;
    else if (prop === "SUB_TIPO" || prop === "SUBTIPO") raw = fallbackItem.subTipo;
    else if (prop === "SYSTEM TAG" || prop === "SYSTEMTAG") raw = fallbackItem.systemTag;
    else if (prop === "REV") raw = fallbackItem.rev;
    else if (prop === "TENSION") raw = fallbackItem.tension;
    else if (prop === "ESC/ACC" || prop === "ESCACC") raw = fallbackItem.escAcc;
    else if (prop === "TIPOMATERIAL" || prop === "TIPO DE MATERIAL") raw = fallbackItem.tipoMaterial;
    else if (prop === "NAME") raw = fallbackItem.name;
    else if (prop === "GLOBALID") raw = fallbackItem.globalId;
    const str = raw === 0 || raw === false ? String(raw) : String(raw ?? "").trim();
    return str.length > 0 ? str : "-";
  }

  return "-";
}

/**
 * Immutably reorders cascading filter rows from `fromIndex` to `toIndex`.
 */
export function reorderCascadingRows(rows = [], fromIndex, toIndex) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list;
  }
  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  return list;
}

function extractComparableStrings(record, fieldRef) {
  if (!fieldRef || (!fieldRef.category && !fieldRef.property)) return [];
  const resolved = resolveFieldValuesForRecord(record, fieldRef);
  const out = [];
  for (const item of resolved?.items || []) {
    const str = String(item?.label ?? item?.raw ?? "").trim();
    if (str.length > 0) out.push(str);
  }
  return out;
}

function recordMatchesCascadingRow(record, row) {
  const val = row?.value ?? CASCADING_ALL;
  if (val === CASCADING_ALL) return true;
  const fieldRef = row.field || (row.fieldId ? decodeFieldRef(row.fieldId) : null);
  if (!fieldRef) return true;

  const vals = extractComparableStrings(record, fieldRef);
  if (val === CASCADING_ASSIGNED) return vals.length > 0;
  if (val === CASCADING_UNASSIGNED) return vals.length === 0;
  return vals.some((v) => v === val);
}

/**
 * Evaluates a dynamic ordered list of cascading property/value rows against
 * visible selectable IFC records (including untagged elements and unsaved overlays).
 *
 * - Base = visible selectable records matching `freeText`.
 * - Row i computes its distinct option list from the records passing rows 0..i-1.
 * - Preserves valid downstream selections; resets invalid downstream selections to
 *   `All` and reports their IDs in `resetRowIds`.
 * - Treats missing/blank as unassigned and `"0"` as a populated value.
 */
export function evaluateCascadingFilter({
  records = [],
  freeText = "",
  rows = DEFAULT_FIND_TAGS_ROWS,
  maxOptions = 250,
} = {}) {
  const trimmedText = String(freeText || "").trim();
  const eligible = [];
  for (const rec of records) {
    if (!isSelectableElementRecord(rec)) continue;
    if (trimmedText && !matchesQuickSearchRecord(rec, trimmedText)) continue;
    eligible.push(rec);
  }

  let current = eligible;
  const rowOptions = [];
  const normalizedRows = [];
  const resetRowIds = [];

  for (let i = 0; i < rows.length; i += 1) {
    const rawRow = rows[i];
    const field = rawRow.field || (rawRow.fieldId ? decodeFieldRef(rawRow.fieldId) : null);
    const fieldId = rawRow.fieldId || (field ? encodeFieldRef(field) : "");

    let assignedCount = 0;
    let unassignedCount = 0;
    const valueCounts = new Map();

    if (field) {
      for (const rec of current) {
        const vals = extractComparableStrings(rec, field);
        if (vals.length === 0) {
          unassignedCount += 1;
        } else {
          assignedCount += 1;
          const uniqueForRec = new Set(vals);
          for (const v of uniqueForRec) {
            valueCounts.set(v, (valueCounts.get(v) || 0) + 1);
          }
        }
      }
    }

    const sortedValues = Array.from(valueCounts.entries())
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: "base" }));
    const truncated = sortedValues.length > maxOptions;
    const boundedValues = truncated ? sortedValues.slice(0, maxOptions) : sortedValues;

    let selectedValue = rawRow.value === undefined || rawRow.value === null ? CASCADING_ALL : String(rawRow.value);
    const validExactSet = new Set(valueCounts.keys());

    // Preserve valid downstream choice; reset invalid choice to All and mark reset
    if (
      selectedValue !== CASCADING_ALL &&
      selectedValue !== CASCADING_ASSIGNED &&
      selectedValue !== CASCADING_UNASSIGNED &&
      !validExactSet.has(selectedValue)
    ) {
      selectedValue = CASCADING_ALL;
      resetRowIds.push(rawRow.id || `row-${i}`);
    }

    const nextRow = {
      id: rawRow.id || `row-${i}`,
      field,
      fieldId,
      value: selectedValue,
    };
    normalizedRows.push(nextRow);
    rowOptions.push({
      id: nextRow.id,
      fieldId,
      totalCount: current.length,
      assignedCount,
      unassignedCount,
      values: boundedValues.map(([value, count]) => ({ value, count })),
      totalDistinctValues: sortedValues.length,
      truncated,
    });

    if (selectedValue !== CASCADING_ALL && field) {
      current = current.filter((rec) => recordMatchesCascadingRow(rec, nextRow));
    }
  }

  return {
    baseCount: eligible.length,
    matchedRecords: current,
    matchedKeys: current.map((r) => r.key),
    rowOptions,
    normalizedRows,
    resetRowIds,
  };
}

/**
 * Converts a Find Tags cascading filter (including free text and Assigned/Unassigned
 * presence conditions) into a versioned `saved_sets` Search Set definition so recall
 * reproduces the exact same model/local ID keys.
 */
export function cascadingRowsToSearchSetDefinition(rows = [], freeText = "") {
  const rules = [];
  for (const row of rows) {
    const val = row?.value ?? CASCADING_ALL;
    if (val === CASCADING_ALL) continue;
    const field = row.field || (row.fieldId ? decodeFieldRef(row.fieldId) : null);
    if (!field) continue;

    let condition = "=";
    let value = val;
    if (val === CASCADING_ASSIGNED) {
      condition = "populated";
      value = "";
    } else if (val === CASCADING_UNASSIGNED) {
      condition = "empty";
      value = "";
    }

    rules.push({
      op: "AND",
      ...(field.namespace ? { namespace: field.namespace } : {}),
      ...(field.origin ? { origin: field.origin } : {}),
      category: field.category || "",
      property: field.property || "",
      condition,
      value,
    });
  }

  return {
    schemaVersion: SAVED_SET_SCHEMA_VERSION,
    rules,
    matchCase: false,
    toleranceMm: 1.0,
    scopeKeys: null,
    filterText: String(freeText || "").trim(),
  };
}
