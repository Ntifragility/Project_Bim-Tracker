// packages/ribbon-chrome/src/custom-tree-controls.js
// Pure-DOM controls for Selection Tree -> Custom mode (multi-criteria AND filters,
// dependent value suggestions, 0-3 ordered Group-by levels, summary & bulk actions).
// Zero Three.js / viewer-core imports.

const DEFAULT_PINNED_FIELDS = [
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO", label: "PLANO", kind: "text" },
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO", label: "SUB_TIPO", kind: "text" },
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "ESC/ACC", label: "ESC/ACC", kind: "text" },
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "TENSION", label: "TENSION", kind: "text" },
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "REV", label: "REV", kind: "text" },
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "UNIQUE TAG", label: "UNIQUE TAG", kind: "text" },
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SYSTEM TAG", label: "SYSTEM TAG", kind: "text" },
  { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "TIPO DE MATERIAL", label: "TIPO DE MATERIAL", kind: "text" },
  { namespace: "identity", origin: "core", category: "Identity", property: "Model", label: "Model", kind: "text" },
  { namespace: "identity", origin: "core", category: "Identity", property: "Name", label: "Name", kind: "text" },
  { namespace: "identity", origin: "core", category: "Identity", property: "IFC Class", label: "IFC Class", kind: "text" },
  { namespace: "identity", origin: "core", category: "Identity", property: "Family", label: "Family", kind: "text" },
  { namespace: "identity", origin: "core", category: "Identity", property: "Type", label: "Type", kind: "text" },
  { namespace: "identity", origin: "core", category: "Identity", property: "Storey", label: "Storey", kind: "text" },
  { namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Width", label: "Width", kind: "length" },
  { namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Height", label: "Height", kind: "length" },
  { namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Length", label: "Length", kind: "length" },
  { namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Diameter", label: "Diameter", kind: "length" },
];

const TEXT_CONDITIONS = [
  { value: "=", label: "=" },
  { value: "contains", label: "Contains" },
  { value: "empty", label: "Is empty" },
  { value: "populated", label: "Is populated" },
];

const NUMERIC_CONDITIONS = [
  { value: "=", label: "=" },
  { value: "contains", label: "Contains" },
  { value: ">", label: ">" },
  { value: ">=", label: "≥" },
  { value: "<", label: "<" },
  { value: "<=", label: "≤" },
  { value: "empty", label: "Is empty" },
  { value: "populated", label: "Is populated" },
];

const NORMALIZED_DIM_PROPS = new Set(["width", "height", "length", "diameter"]);

function normalizeLocalRef(raw = {}) {
  const category = String(raw?.category ?? "").trim();
  const property = String(raw?.property ?? "").trim();
  const nsRaw = String(raw?.namespace ?? "").trim().toLowerCase();
  const originRaw = String(raw?.origin ?? "").trim().toLowerCase();
  if (!category && !property && !nsRaw) {
    return { namespace: "", origin: "", category: "", property: "" };
  }
  if (nsRaw === "identity") return { namespace: "identity", origin: "core", category: category || "Identity", property };
  if (nsRaw === "dimensions") return { namespace: "dimensions", origin: "normalized", category: category || "Dimensions", property };
  if (nsRaw === "engineering") return { namespace: "engineering", origin: "effective", category: category || "CCP_TRAY_SYSTEM", property };
  if (nsRaw === "native") {
    const origin = ["instance", "type", "unknown", "effective"].includes(originRaw) ? originRaw : "effective";
    return { namespace: "native", origin, category, property };
  }
  const catLower = category.toLowerCase();
  if (catLower === "identity") return { namespace: "identity", origin: "core", category: "Identity", property };
  if (catLower === "dimensions" && NORMALIZED_DIM_PROPS.has(property.toLowerCase())) {
    return { namespace: "dimensions", origin: "normalized", category: "Dimensions", property };
  }
  if (catLower === "ccp_tray_system") return { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property };
  return { namespace: "native", origin: "effective", category, property };
}

function fieldKey(fieldOrCat, maybeProp) {
  const ref = typeof fieldOrCat === "object"
    ? normalizeLocalRef(fieldOrCat)
    : normalizeLocalRef({ category: fieldOrCat, property: maybeProp });
  if (!ref.property && !ref.category) return "";
  return JSON.stringify([ref.namespace, ref.origin, ref.category, ref.property]);
}

function parseFieldKey(key) {
  const str = String(key || "");
  if (!str) return { namespace: "", origin: "", category: "", property: "" };
  if (str.startsWith("[")) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr) && arr.length >= 4) {
        return normalizeLocalRef({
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
    return normalizeLocalRef({ category: str.slice(0, idx), property: str.slice(idx + 2) });
  }
  return { namespace: "", origin: "", category: "", property: "" };
}

function formatOriginSuffix(origin) {
  if (origin === "instance") return "Instance";
  if (origin === "type") return "Type";
  if (origin === "unknown") return "Unknown";
  return "";
}

function formatFieldLabel(f) {
  if (f.label && f.namespace === "native") return f.label;
  if (f.namespace === "native") {
    const orig = formatOriginSuffix(f.origin);
    return orig ? `${f.property} · ${f.category} · ${orig}` : `${f.property} · ${f.category}`;
  }
  if (f.namespace === "dimensions") {
    return `${f.label || f.property} · Dimensions (Normalized)`;
  }
  if (f.namespace === "engineering") {
    return `${f.label || f.property} · Engineering`;
  }
  if (f.namespace === "identity") {
    return `${f.label || f.property} · Identity`;
  }
  return `${f.label || f.property} (${f.category})`;
}

function isNumericKind(kind) {
  return kind === "length" || kind === "number" || kind === "angle" || kind === "volume" || kind === "area";
}

export function createCustomTreeControls({
  doc,
  inspector,
  customTreeConfig = {},
  getFilterText = () => "",
  onClearSearch = () => {},
  onQueryChange = () => {},
  onSelectMatches = () => {},
  onIsolateMatches = () => {},
} = {}) {
  const pinnedFields = Array.isArray(customTreeConfig?.pinnedFields) && customTreeConfig.pinnedFields.length > 0
    ? customTreeConfig.pinnedFields.map((p) => ({ ...normalizeLocalRef(p), label: p.label || p.property, kind: p.kind || (p.category === "Dimensions" ? "length" : "text") }))
    : DEFAULT_PINNED_FIELDS;
  const preferredDefaults = Array.isArray(customTreeConfig?.defaultGroupBy)
    ? customTreeConfig.defaultGroupBy.map((g) => normalizeLocalRef(g))
    : [
        { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "PLANO" },
        { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO" },
        { namespace: "engineering", origin: "effective", category: "CCP_TRAY_SYSTEM", property: "ESC/ACC" },
      ];

  let nextRowId = 1;
  const makeEmptyRow = () => ({
    id: `r${nextRowId++}`,
    namespace: "",
    origin: "",
    category: "",
    property: "",
    condition: "=",
    value: "",
  });

  let filterRows = [makeEmptyRow(), makeEmptyRow()];
  let groupBy = [];
  let defaultsSeeded = false;
  let filtersCollapsed = false;
  let groupByCollapsed = false;
  let queryGeneration = 0;
  let debounceTimer = null;
  let staleWarningText = "";

  const root = doc.createElement("div");
  root.id = "nw-custom-tree-controls";
  root.style.cssText =
    "display:none;flex-direction:column;gap:5px;padding:6px 8px;border-bottom:1px solid var(--rs-border,#1e293b);" +
    "background:var(--rs-chrome,#0b1220);flex-shrink:0;font-size:11.5px;color:var(--rs-text,#cbd5e1);max-height:42vh;overflow-y:auto;";

  // Escape inside custom dropdowns/inputs closes/blurs without leaking to viewer Escape
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (doc.activeElement && typeof doc.activeElement.blur === "function") {
        doc.activeElement.blur();
      }
    }
  });

  const filtersHeader = doc.createElement("div");
  filtersHeader.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:4px;";
  const filtersTitle = doc.createElement("strong");
  filtersTitle.textContent = "Filters";
  filtersTitle.style.cssText = "font-size:11px;color:var(--rs-muted,#94a3b8);text-transform:uppercase;letter-spacing:0.04em;";
  const btnToggleFilters = doc.createElement("button");
  btnToggleFilters.type = "button";
  btnToggleFilters.textContent = "−";
  btnToggleFilters.setAttribute("aria-label", "Toggle Filters section");
  btnToggleFilters.style.cssText =
    "background:var(--rs-btn-bg,transparent);color:var(--rs-text,#94a3b8);border:1px solid var(--rs-border,#334155);border-radius:0;padding:0 5px;font-size:11px;cursor:pointer;";
  btnToggleFilters.addEventListener("click", () => {
    filtersCollapsed = !filtersCollapsed;
    btnToggleFilters.textContent = filtersCollapsed ? "+" : "−";
    filtersBody.style.display = filtersCollapsed ? "none" : "flex";
  });
  filtersHeader.append(filtersTitle, btnToggleFilters);

  const filtersBody = doc.createElement("div");
  filtersBody.style.cssText = "display:flex;flex-direction:column;gap:5px;";

  const filtersRowsWrap = doc.createElement("div");
  filtersRowsWrap.style.cssText = "display:flex;flex-direction:column;gap:4px;";

  const filtersBtnRow = doc.createElement("div");
  filtersBtnRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;";
  const btnAddFilter = doc.createElement("button");
  btnAddFilter.type = "button";
  btnAddFilter.textContent = "+ Add filter";
  btnAddFilter.className = "rc-rs-btn";
  btnAddFilter.style.cssText =
    "background:var(--rs-btn-bg,#1e293b);color:var(--rs-text,#7dd3fc);border:1px solid var(--rs-border,#334155);border-radius:0;padding:2px 7px;font-size:11px;cursor:pointer;";
  btnAddFilter.addEventListener("click", () => {
    filterRows.push(makeEmptyRow());
    renderFilterRows();
  });

  const btnClear = doc.createElement("button");
  btnClear.type = "button";
  btnClear.textContent = "Clear";
  btnClear.className = "rc-rs-btn";
  btnClear.style.cssText =
    "background:var(--rs-btn-bg,transparent);color:var(--rs-text,#94a3b8);border:1px solid var(--rs-border,#334155);border-radius:0;padding:2px 7px;font-size:11px;cursor:pointer;";
  btnClear.addEventListener("click", () => {
    filterRows = [makeEmptyRow(), makeEmptyRow()];
    staleWarningText = "";
    onClearSearch();
    bumpQuery(false);
    renderFilterRows();
  });
  filtersBtnRow.append(btnAddFilter, btnClear);
  filtersBody.append(filtersRowsWrap, filtersBtnRow);

  // Group By Section
  const groupHeader = doc.createElement("div");
  groupHeader.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:4px;margin-top:2px;";
  const groupTitle = doc.createElement("strong");
  groupTitle.textContent = "Group by";
  groupTitle.style.cssText = "font-size:11px;color:var(--rs-muted,#94a3b8);text-transform:uppercase;letter-spacing:0.04em;";
  const btnToggleGroup = doc.createElement("button");
  btnToggleGroup.type = "button";
  btnToggleGroup.textContent = "−";
  btnToggleGroup.setAttribute("aria-label", "Toggle Group by section");
  btnToggleGroup.style.cssText =
    "background:var(--rs-btn-bg,transparent);color:var(--rs-text,#94a3b8);border:1px solid var(--rs-border,#334155);border-radius:0;padding:0 5px;font-size:11px;cursor:pointer;";
  btnToggleGroup.addEventListener("click", () => {
    groupByCollapsed = !groupByCollapsed;
    btnToggleGroup.textContent = groupByCollapsed ? "+" : "−";
    groupBody.style.display = groupByCollapsed ? "none" : "flex";
  });
  groupHeader.append(groupTitle, btnToggleGroup);

  const groupBody = doc.createElement("div");
  groupBody.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:4px;";

  // Issues & Status
  const issuesBox = doc.createElement("div");
  issuesBox.setAttribute("role", "status");
  issuesBox.setAttribute("aria-live", "polite");
  issuesBox.style.cssText =
    "display:none;background:#451a03;border:1px solid #b45309;color:#fde68a;border-radius:4px;padding:4px 7px;font-size:10.5px;";

  // Summary & Bulk Actions
  const summaryLine = doc.createElement("div");
  summaryLine.id = "nw-custom-summary";
  summaryLine.style.cssText = "font-size:11px;color:var(--rs-muted,#94a3b8);font-variant-numeric:tabular-nums;";
  summaryLine.textContent = "0 matches · 0 selected";

  const bulkRow = doc.createElement("div");
  bulkRow.style.cssText = "display:flex;gap:4px;flex-wrap:wrap;";
  const btnSelectMatches = doc.createElement("button");
  btnSelectMatches.type = "button";
  btnSelectMatches.id = "nw-custom-select-matches";
  btnSelectMatches.textContent = "Select matches";
  btnSelectMatches.className = "rc-rs-btn";
  btnSelectMatches.style.cssText =
    "flex:1;min-width:100px;background:var(--rs-btn-bg,#0284c7);color:var(--rs-text,#f8fafc);border:1px solid var(--rs-border,#334155);border-radius:0;padding:3px 8px;font-size:11.5px;font-weight:500;cursor:pointer;";
  btnSelectMatches.addEventListener("click", () => onSelectMatches());

  const btnIsolateMatches = doc.createElement("button");
  btnIsolateMatches.type = "button";
  btnIsolateMatches.id = "nw-custom-isolate-matches";
  btnIsolateMatches.textContent = "Isolate matches";
  btnIsolateMatches.className = "rc-rs-btn";
  btnIsolateMatches.style.cssText =
    "flex:1;min-width:100px;background:var(--rs-btn-bg,#1e293b);color:var(--rs-text,#e2e8f0);border:1px solid var(--rs-border,#475569);border-radius:0;padding:3px 8px;font-size:11.5px;font-weight:500;cursor:pointer;";
  btnIsolateMatches.addEventListener("click", () => onIsolateMatches());
  bulkRow.append(btnSelectMatches, btnIsolateMatches);

  root.append(filtersHeader, filtersBody, groupHeader, groupBody, issuesBox, summaryLine, bulkRow);

  function buildCatalogOptions() {
    const structuredCatalog = typeof inspector.getCustomFieldCatalog === "function"
      ? inspector.getCustomFieldCatalog()
      : null;
    const availableKeys = new Set();
    const byKey = new Map();
    const allFields = [];

    if (Array.isArray(structuredCatalog)) {
      for (const item of structuredCatalog) {
        const ref = normalizeLocalRef(item);
        const k = fieldKey(ref);
        if (!k) continue;
        availableKeys.add(k);
        byKey.set(k, {
          key: k,
          ...ref,
          label: item.label || formatFieldLabel(ref),
          kind: item.kind || "text",
          available: true,
        });
      }
    } else {
      const legacyCatalog = inspector.getPropertyCatalog?.() || {};
      for (const [cat, props] of Object.entries(legacyCatalog)) {
        for (const prop of Object.keys(props || {})) {
          const ref = normalizeLocalRef({ category: cat, property: prop });
          const k = fieldKey(ref);
          availableKeys.add(k);
          byKey.set(k, {
            key: k,
            ...ref,
            label: formatFieldLabel(ref),
            kind: ref.namespace === "dimensions" ? "length" : "text",
            available: true,
          });
        }
      }
    }

    const added = new Set();
    for (const p of pinnedFields) {
      const ref = normalizeLocalRef(p);
      const k = fieldKey(ref);
      const existing = byKey.get(k);
      if (existing || ref.namespace === "identity" || ref.namespace === "dimensions" || ref.namespace === "engineering") {
        added.add(k);
        const entry = existing || {
          key: k,
          ...ref,
          label: formatFieldLabel(p),
          kind: p.kind || (ref.namespace === "dimensions" ? "length" : "text"),
          available: availableKeys.has(k) || ref.property === "Model",
        };
        allFields.push(entry);
        if (!byKey.has(k)) byKey.set(k, entry);
      }
    }

    const remaining = Array.from(byKey.values())
      .filter((f) => !added.has(f.key))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
    for (const f of remaining) {
      added.add(f.key);
      allFields.push(f);
    }

    return { allFields, availableKeys, byKey };
  }

  function seedDefaultGroupByIfNeeded() {
    if (defaultsSeeded) return;
    const { availableKeys } = buildCatalogOptions();
    if (availableKeys.size === 0) return;
    defaultsSeeded = true;
    const seeded = [];
    for (const f of preferredDefaults) {
      const ref = normalizeLocalRef(f);
      if (availableKeys.has(fieldKey(ref))) {
        seeded.push(ref);
      }
    }
    groupBy = seeded;
  }

  function bumpQuery(debounced = false) {
    queryGeneration += 1;
    staleWarningText = "";
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (debounced) {
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        onQueryChange();
      }, 150);
    } else {
      onQueryChange();
    }
  }

  function renderFilterRows() {
    const { allFields, byKey } = buildCatalogOptions();
    filtersRowsWrap.innerHTML = "";

    filterRows.forEach((row, idx) => {
      const ruleCard = doc.createElement("div");
      ruleCard.setAttribute("data-custom-rule-row", String(idx));
      ruleCard.style.cssText =
        "display:flex;flex-direction:column;gap:3px;padding:4px;background:var(--rs-bg,#0f172a);" +
        "border:1px solid var(--rs-border,#334155);";

      const topLine = doc.createElement("div");
      topLine.style.cssText = "display:flex;align-items:center;gap:4px;min-width:0;";

      if (idx > 0) {
        const andBadge = doc.createElement("span");
        andBadge.textContent = "AND";
        andBadge.style.cssText = "font-size:10px;color:var(--rs-accent,#38bdf8);font-weight:700;flex-shrink:0;";
        topLine.appendChild(andBadge);
      }

      const propSel = doc.createElement("select");
      propSel.className = "rc-rs-select";
      propSel.setAttribute("aria-label", `Filter ${idx + 1} property`);
      propSel.style.cssText =
        "flex:1;min-width:0;width:100%;height:24px;background:var(--rs-input-bg,#1e293b);color:var(--rs-text,#f8fafc);" +
        "border:1px solid var(--rs-border,#475569);border-radius:0;padding:2px 4px;font-size:11.5px;";
      const emptyOpt = doc.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "Property…";
      propSel.appendChild(emptyOpt);

      const curKey = row.property ? fieldKey(row) : "";
      let foundCur = !curKey;
      let selectedLabel = "";
      for (const f of allFields) {
        const opt = doc.createElement("option");
        opt.value = f.key;
        opt.textContent = f.label;
        if (f.key === curKey) {
          opt.selected = true;
          foundCur = true;
          selectedLabel = f.label;
        }
        propSel.appendChild(opt);
      }
      if (!foundCur && curKey) {
        const unavail = doc.createElement("option");
        unavail.value = curKey;
        selectedLabel = `(Unavailable) ${formatFieldLabel(row)}`;
        unavail.textContent = selectedLabel;
        unavail.selected = true;
        propSel.appendChild(unavail);
      }
      propSel.title = selectedLabel || "Select property";
      topLine.appendChild(propSel);

      const bottomLine = doc.createElement("div");
      bottomLine.style.cssText = "display:flex;align-items:center;gap:4px;min-width:0;flex-wrap:nowrap;";

      const selectedMeta = curKey ? byKey.get(curKey) : null;
      const condList = !selectedMeta || isNumericKind(selectedMeta.kind) ? NUMERIC_CONDITIONS : TEXT_CONDITIONS;

      const condSel = doc.createElement("select");
      condSel.className = "rc-rs-select";
      condSel.setAttribute("aria-label", `Filter ${idx + 1} condition`);
      condSel.style.cssText =
        "width:78px;flex-shrink:0;height:24px;background:var(--rs-input-bg,#1e293b);color:var(--rs-text,#f8fafc);" +
        "border:1px solid var(--rs-border,#475569);border-radius:0;padding:2px 4px;font-size:11.5px;";
      let hasCurCond = false;
      for (const c of condList) {
        const opt = doc.createElement("option");
        opt.value = c.value;
        opt.textContent = c.label;
        if (c.value === row.condition) {
          opt.selected = true;
          hasCurCond = true;
        }
        condSel.appendChild(opt);
      }
      if (!hasCurCond && row.condition) {
        const extra = doc.createElement("option");
        extra.value = row.condition;
        extra.textContent = row.condition;
        extra.selected = true;
        condSel.appendChild(extra);
      }

      const dlId = `nw-custom-dl-${row.id}`;
      const valInput = doc.createElement("input");
      valInput.type = "text";
      valInput.className = "rc-rs-input";
      valInput.value = row.value;
      valInput.title = row.value || "Filter value";
      valInput.placeholder = "Value…";
      valInput.setAttribute("aria-label", `Filter ${idx + 1} value`);
      valInput.setAttribute("list", dlId);
      valInput.disabled = row.condition === "empty" || row.condition === "populated";
      valInput.style.cssText =
        "flex:1;min-width:0;height:24px;background:var(--rs-input-bg,#1e293b);color:var(--rs-text,#f8fafc);" +
        "border:1px solid var(--rs-border,#475569);border-radius:0;padding:2px 6px;font-size:11.5px;" +
        (valInput.disabled ? "opacity:0.45;" : "");

      const dl = doc.createElement("datalist");
      dl.id = dlId;

      const populateSuggestions = () => {
        if (!row.property || valInput.disabled) return;
        const suggestions = inspector.getCustomFieldSuggestions?.({
          targetRuleIndex: idx,
          rules: filterRows,
          filterText: getFilterText(),
        }) || [];
        dl.innerHTML = "";
        for (const s of suggestions) {
          const opt = doc.createElement("option");
          opt.value = s;
          dl.appendChild(opt);
        }
      };

      valInput.addEventListener("focus", populateSuggestions);
      valInput.addEventListener("input", () => {
        row.value = valInput.value;
        valInput.title = row.value || "Filter value";
        bumpQuery(true);
      });

      propSel.addEventListener("change", () => {
        const meta = byKey.get(propSel.value) || parseFieldKey(propSel.value);
        row.namespace = meta.namespace || "";
        row.origin = meta.origin || "";
        row.category = meta.category || "";
        row.property = meta.property || "";
        if (!row.property) {
          row.value = "";
        } else if (meta.kind && !isNumericKind(meta.kind) && [">", ">=", "<", "<="].includes(row.condition)) {
          row.condition = "=";
        }
        renderFilterRows();
        bumpQuery(false);
      });

      condSel.addEventListener("change", () => {
        row.condition = condSel.value;
        valInput.disabled = row.condition === "empty" || row.condition === "populated";
        valInput.style.opacity = valInput.disabled ? "0.45" : "1";
        if (valInput.disabled) {
          row.value = "";
          valInput.value = "";
          valInput.title = "";
        }
        bumpQuery(false);
      });

      const btnRem = doc.createElement("button");
      btnRem.type = "button";
      btnRem.textContent = "×";
      btnRem.title = `Remove filter ${idx + 1}`;
      btnRem.setAttribute("aria-label", `Remove filter ${idx + 1}`);
      btnRem.style.cssText =
        "width:24px;height:24px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;" +
        "background:var(--rs-btn-bg,transparent);color:var(--rs-text,#94a3b8);border:1px solid var(--rs-border,#334155);" +
        "border-radius:0;font-size:13px;cursor:pointer;padding:0;";
      btnRem.addEventListener("click", () => {
        filterRows.splice(idx, 1);
        if (filterRows.length === 0) filterRows.push(makeEmptyRow());
        renderFilterRows();
        bumpQuery(false);
      });

      bottomLine.append(condSel, valInput, dl, btnRem);
      ruleCard.append(topLine, bottomLine);
      filtersRowsWrap.appendChild(ruleCard);
    });
  }

  function renderGroupByControls() {
    const { allFields, byKey } = buildCatalogOptions();
    groupBody.innerHTML = "";

    groupBy.forEach((g, idx) => {
      const chip = doc.createElement("div");
      chip.style.cssText =
        "display:flex;align-items:center;gap:3px;background:var(--rs-bg,#1e293b);border:1px solid var(--rs-border,#334155);border-radius:0;padding:2px 4px;max-width:100%;";

      const num = doc.createElement("span");
      num.textContent = String(idx + 1);
      num.style.cssText = "font-size:10px;color:var(--rs-accent,#38bdf8);font-weight:700;";

      const sel = doc.createElement("select");
      sel.className = "rc-rs-select";
      sel.setAttribute("aria-label", `Group level ${idx + 1}`);
      sel.style.cssText = "background:var(--rs-input-bg,#0f172a);color:var(--rs-text,#f8fafc);border:1px solid var(--rs-border,#475569);border-radius:0;padding:1px 3px;font-size:11px;max-width:150px;height:22px;";
      const curKey = fieldKey(g);
      let found = false;
      for (const f of allFields) {
        const opt = doc.createElement("option");
        opt.value = f.key;
        opt.textContent = f.label;
        if (f.key === curKey) {
          opt.selected = true;
          found = true;
        }
        sel.appendChild(opt);
      }
      if (!found && curKey) {
        const unavail = doc.createElement("option");
        unavail.value = curKey;
        unavail.textContent = `(Unavailable) ${formatFieldLabel(g)}`;
        unavail.selected = true;
        sel.appendChild(unavail);
      }
      sel.addEventListener("change", () => {
        const meta = byKey.get(sel.value) || parseFieldKey(sel.value);
        groupBy[idx] = {
          namespace: meta.namespace || "",
          origin: meta.origin || "",
          category: meta.category || "",
          property: meta.property || "",
        };
        renderGroupByControls();
        bumpQuery(false);
      });

      const btnUp = doc.createElement("button");
      btnUp.type = "button";
      btnUp.textContent = "↑";
      btnUp.disabled = idx === 0;
      btnUp.setAttribute("aria-label", `Move group level ${idx + 1} up`);
      btnUp.style.cssText = "background:transparent;color:#94a3b8;border:none;font-size:10px;cursor:pointer;padding:0 2px;";
      btnUp.addEventListener("click", () => {
        if (idx === 0) return;
        [groupBy[idx - 1], groupBy[idx]] = [groupBy[idx], groupBy[idx - 1]];
        renderGroupByControls();
        bumpQuery(false);
      });

      const btnDown = doc.createElement("button");
      btnDown.type = "button";
      btnDown.textContent = "↓";
      btnDown.disabled = idx === groupBy.length - 1;
      btnDown.setAttribute("aria-label", `Move group level ${idx + 1} down`);
      btnDown.style.cssText = "background:transparent;color:#94a3b8;border:none;font-size:10px;cursor:pointer;padding:0 2px;";
      btnDown.addEventListener("click", () => {
        if (idx >= groupBy.length - 1) return;
        [groupBy[idx + 1], groupBy[idx]] = [groupBy[idx], groupBy[idx + 1]];
        renderGroupByControls();
        bumpQuery(false);
      });

      const btnDel = doc.createElement("button");
      btnDel.type = "button";
      btnDel.textContent = "×";
      btnDel.setAttribute("aria-label", `Remove group level ${idx + 1}`);
      btnDel.style.cssText = "background:transparent;color:#94a3b8;border:none;font-size:11px;cursor:pointer;padding:0 2px;";
      btnDel.addEventListener("click", () => {
        groupBy.splice(idx, 1);
        renderGroupByControls();
        bumpQuery(false);
      });

      chip.append(num, sel, btnUp, btnDown, btnDel);
      groupBody.appendChild(chip);
    });

    if (groupBy.length < 3) {
      const btnAddLvl = doc.createElement("button");
      btnAddLvl.type = "button";
      btnAddLvl.textContent = "+ Level";
      btnAddLvl.className = "rc-rs-btn";
      btnAddLvl.style.cssText =
        "background:var(--rs-btn-bg,#1e293b);color:var(--rs-text,#7dd3fc);border:1px solid var(--rs-border,#334155);border-radius:0;padding:2px 7px;font-size:11px;cursor:pointer;";
      btnAddLvl.addEventListener("click", () => {
        const used = new Set(groupBy.map((g) => fieldKey(g)));
        const nextField = allFields.find((f) => !used.has(f.key)) || {
          namespace: "identity",
          origin: "core",
          category: "Identity",
          property: "Model",
        };
        groupBy.push({
          namespace: nextField.namespace,
          origin: nextField.origin,
          category: nextField.category,
          property: nextField.property,
        });
        renderGroupByControls();
        bumpQuery(false);
      });
      groupBody.appendChild(btnAddLvl);
    }
  }

  function getQuery() {
    seedDefaultGroupByIfNeeded();
    return {
      rules: filterRows.map((r) => ({
        namespace: r.namespace,
        origin: r.origin,
        category: r.category,
        property: r.property,
        condition: r.condition,
        value: r.value,
      })),
      groupBy: groupBy.map((g) => ({
        namespace: g.namespace,
        origin: g.origin,
        category: g.category,
        property: g.property,
      })),
      filterText: getFilterText(),
    };
  }

  function updateResultUi(result, selectedCount) {
    const issues = result?.issues || [];
    const matchCount = result?.matchKeys?.length || 0;
    const disabled = Boolean(result?.indexing) || issues.length > 0 || matchCount === 0 || debounceTimer !== null;

    summaryLine.textContent = `${matchCount} match${matchCount === 1 ? "" : "es"} · ${selectedCount} selected`;
    btnSelectMatches.disabled = disabled;
    btnIsolateMatches.disabled = disabled;
    btnSelectMatches.style.opacity = disabled ? "0.45" : "1";
    btnIsolateMatches.style.opacity = disabled ? "0.45" : "1";

    const msg = staleWarningText || issues.join(" ");
    issuesBox.textContent = msg;
    issuesBox.style.display = msg ? "block" : "none";
  }

  function setVisible(visible) {
    root.style.display = visible ? "flex" : "none";
    if (visible) {
      seedDefaultGroupByIfNeeded();
      if (filtersRowsWrap.children.length === 0) renderFilterRows();
      if (groupBody.children.length === 0) renderGroupByControls();
    }
  }

  function setStaleWarning(msg) {
    staleWarningText = String(msg || "");
    if (staleWarningText) {
      issuesBox.textContent = staleWarningText;
      issuesBox.style.display = "block";
    }
  }

  function dispose() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  return {
    el: root,
    setVisible,
    getQuery,
    getGeneration: () => queryGeneration,
    isDebouncing: () => debounceTimer !== null,
    updateResultUi,
    setStaleWarning,
    refreshCatalogIfIdle() {
      seedDefaultGroupByIfNeeded();
      // Preserve active focus/caret: only rebuild dropdowns if focus is not inside controls
      if (!root.contains?.(doc.activeElement)) {
        renderFilterRows();
        renderGroupByControls();
      }
    },
    dispose,
  };
}
