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

export const DEFAULT_FIND_TAGS_ROWS = [
  {
    id: "row-plano",
    field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" },
    value: CASCADING_ALL,
  },
  {
    id: "row-sub-tipo",
    field: { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO" },
    value: CASCADING_ALL,
  },
];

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
