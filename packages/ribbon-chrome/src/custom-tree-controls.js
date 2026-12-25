// packages/ribbon-chrome/src/custom-tree-controls.js
// Pure-DOM controls for Selection Tree -> Custom mode (multi-criteria AND filters,
// dependent value suggestions, 0-3 ordered Group-by levels, summary & bulk actions).
// Zero Three.js / viewer-core imports.

const DEFAULT_PINNED_FIELDS = [
  { category: "CCP_TRAY_SYSTEM", property: "PLANO", label: "PLANO" },
  { category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO", label: "SUB_TIPO" },
  { category: "CCP_TRAY_SYSTEM", property: "ESC/ACC", label: "ESC/ACC" },
  { category: "CCP_TRAY_SYSTEM", property: "TENSION", label: "TENSION" },
  { category: "CCP_TRAY_SYSTEM", property: "REV", label: "REV" },
  { category: "CCP_TRAY_SYSTEM", property: "UNIQUE TAG", label: "UNIQUE TAG" },
  { category: "CCP_TRAY_SYSTEM", property: "SYSTEM TAG", label: "SYSTEM TAG" },
  { category: "CCP_TRAY_SYSTEM", property: "TIPO DE MATERIAL", label: "TIPO DE MATERIAL" },
  { category: "Identity", property: "Model", label: "Model" },
  { category: "Identity", property: "Name", label: "Name" },
  { category: "Identity", property: "IFC Class", label: "IFC Class" },
  { category: "Identity", property: "Family", label: "Family" },
  { category: "Identity", property: "Type", label: "Type" },
  { category: "Identity", property: "Storey", label: "Storey" },
  { category: "Dimensions", property: "Width", label: "Width" },
  { category: "Dimensions", property: "Height", label: "Height" },
  { category: "Dimensions", property: "Length", label: "Length" },
  { category: "Dimensions", property: "Diameter", label: "Diameter" },
];

const CUSTOM_CONDITIONS = [
  { value: "=", label: "=" },
  { value: "contains", label: "Contains" },
  { value: ">", label: ">" },
  { value: ">=", label: "≥" },
  { value: "<", label: "<" },
  { value: "<=", label: "≤" },
  { value: "empty", label: "Is empty" },
  { value: "populated", label: "Is populated" },
];

function fieldKey(category, property) {
  return `${String(category || "").trim()}::${String(property || "").trim()}`;
}

function parseFieldKey(key) {
  const idx = String(key || "").indexOf("::");
  if (idx < 0) return { category: "", property: "" };
  return { category: key.slice(0, idx), property: key.slice(idx + 2) };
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
    ? customTreeConfig.pinnedFields
    : DEFAULT_PINNED_FIELDS;
  const preferredDefaults = Array.isArray(customTreeConfig?.defaultGroupBy)
    ? customTreeConfig.defaultGroupBy
    : [
        { category: "CCP_TRAY_SYSTEM", property: "PLANO" },
        { category: "CCP_TRAY_SYSTEM", property: "SUB_TIPO" },
        { category: "CCP_TRAY_SYSTEM", property: "ESC/ACC" },
      ];

  let nextRowId = 1;
  const makeEmptyRow = () => ({ id: `r${nextRowId++}`, category: "", property: "", condition: "=", value: "" });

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
    "display:none;flex-direction:column;gap:6px;padding:6px 10px;border-bottom:1px solid #1e293b;" +
    "background:#0b1220;flex-shrink:0;font-size:11px;color:#cbd5e1;";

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
  filtersTitle.style.cssText = "font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.04em;";
  const btnToggleFilters = doc.createElement("button");
  btnToggleFilters.type = "button";
  btnToggleFilters.textContent = "−";
  btnToggleFilters.setAttribute("aria-label", "Toggle Filters section");
  btnToggleFilters.style.cssText =
    "background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:3px;padding:0 5px;font-size:11px;cursor:pointer;";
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
  btnAddFilter.style.cssText =
    "background:#1e293b;color:#7dd3fc;border:1px solid #334155;border-radius:4px;padding:2px 7px;font-size:10.5px;cursor:pointer;";
  btnAddFilter.addEventListener("click", () => {
    filterRows.push(makeEmptyRow());
    renderFilterRows();
  });

  const btnClear = doc.createElement("button");
  btnClear.type = "button";
  btnClear.textContent = "Clear";
  btnClear.style.cssText =
    "background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:4px;padding:2px 7px;font-size:10.5px;cursor:pointer;";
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
  groupTitle.style.cssText = "font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.04em;";
  const btnToggleGroup = doc.createElement("button");
  btnToggleGroup.type = "button";
  btnToggleGroup.textContent = "−";
  btnToggleGroup.setAttribute("aria-label", "Toggle Group by section");
  btnToggleGroup.style.cssText =
    "background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:3px;padding:0 5px;font-size:11px;cursor:pointer;";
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
  summaryLine.style.cssText = "font-size:11px;color:#94a3b8;font-family:monospace;";
  summaryLine.textContent = "0 matches · 0 selected";

  const bulkRow = doc.createElement("div");
  bulkRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
  const btnSelectMatches = doc.createElement("button");
  btnSelectMatches.type = "button";
  btnSelectMatches.id = "nw-custom-select-matches";
  btnSelectMatches.textContent = "Select matches";
  btnSelectMatches.style.cssText =
    "flex:1;min-width:110px;background:#0284c7;color:#f8fafc;border:none;border-radius:4px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;";
  btnSelectMatches.addEventListener("click", () => onSelectMatches());

  const btnIsolateMatches = doc.createElement("button");
  btnIsolateMatches.type = "button";
  btnIsolateMatches.id = "nw-custom-isolate-matches";
  btnIsolateMatches.textContent = "Isolate matches";
  btnIsolateMatches.style.cssText =
    "flex:1;min-width:110px;background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:4px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;";
  btnIsolateMatches.addEventListener("click", () => onIsolateMatches());
  bulkRow.append(btnSelectMatches, btnIsolateMatches);

  root.append(filtersHeader, filtersBody, groupHeader, groupBody, issuesBox, summaryLine, bulkRow);

  function buildCatalogOptions() {
    const catalog = inspector.getPropertyCatalog?.() || {};
    const availableKeys = new Set();
    const allFields = [];

    for (const [cat, props] of Object.entries(catalog)) {
      for (const prop of Object.keys(props || {})) {
        const k = fieldKey(cat, prop);
        availableKeys.add(k);
      }
    }

    const added = new Set();
    for (const p of pinnedFields) {
      const k = fieldKey(p.category, p.property);
      if (availableKeys.has(k) || p.category === "Identity" || p.category === "Dimensions" || p.category === "CCP_TRAY_SYSTEM") {
        added.add(k);
        allFields.push({
          key: k,
          category: p.category,
          property: p.property,
          label: `${p.label || p.property} (${p.category})`,
          available: availableKeys.has(k) || p.property === "Model",
        });
      }
    }

    for (const [cat, props] of Object.entries(catalog)) {
      for (const prop of Object.keys(props || {})) {
        const k = fieldKey(cat, prop);
        if (added.has(k)) continue;
        added.add(k);
        allFields.push({
          key: k,
          category: cat,
          property: prop,
          label: `${prop} (${cat})`,
          available: true,
        });
      }
    }
    return { allFields, availableKeys };
  }

  function seedDefaultGroupByIfNeeded() {
    if (defaultsSeeded) return;
    const { availableKeys } = buildCatalogOptions();
    if (availableKeys.size === 0) return;
    defaultsSeeded = true;
    const seeded = [];
    for (const f of preferredDefaults) {
      if (availableKeys.has(fieldKey(f.category, f.property))) {
        seeded.push({ category: f.category, property: f.property });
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
    const { allFields, availableKeys } = buildCatalogOptions();
    filtersRowsWrap.innerHTML = "";

    filterRows.forEach((row, idx) => {
      const line = doc.createElement("div");
      line.style.cssText = "display:flex;align-items:center;gap:4px;flex-wrap:wrap;";

      if (idx > 0) {
        const andBadge = doc.createElement("span");
        andBadge.textContent = "AND";
        andBadge.style.cssText = "font-size:9.5px;color:#38bdf8;font-weight:700;min-width:24px;";
        line.appendChild(andBadge);
      }

      const propSel = doc.createElement("select");
      propSel.setAttribute("aria-label", `Filter ${idx + 1} property`);
      propSel.style.cssText =
        "flex:1.2;min-width:110px;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:3px 4px;font-size:10.5px;";
      const emptyOpt = doc.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "Property…";
      propSel.appendChild(emptyOpt);

      const curKey = row.property ? fieldKey(row.category, row.property) : "";
      let foundCur = !curKey;
      for (const f of allFields) {
        const opt = doc.createElement("option");
        opt.value = f.key;
        opt.textContent = f.label;
        if (f.key === curKey) {
          opt.selected = true;
          foundCur = true;
        }
        propSel.appendChild(opt);
      }
      if (!foundCur && curKey) {
        const unavail = doc.createElement("option");
        unavail.value = curKey;
        unavail.textContent = `(Unavailable) ${row.property} (${row.category})`;
        unavail.selected = true;
        propSel.appendChild(unavail);
      }

      const condSel = doc.createElement("select");
      condSel.setAttribute("aria-label", `Filter ${idx + 1} condition`);
      condSel.style.cssText =
        "width:74px;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:3px 4px;font-size:10.5px;";
      for (const c of CUSTOM_CONDITIONS) {
        const opt = doc.createElement("option");
        opt.value = c.value;
        opt.textContent = c.label;
        if (c.value === row.condition) opt.selected = true;
        condSel.appendChild(opt);
      }

      const dlId = `nw-custom-dl-${row.id}`;
      const valInput = doc.createElement("input");
      valInput.type = "text";
      valInput.value = row.value;
      valInput.placeholder = "Value…";
      valInput.setAttribute("aria-label", `Filter ${idx + 1} value`);
      valInput.setAttribute("list", dlId);
      valInput.disabled = row.condition === "empty" || row.condition === "populated";
      valInput.style.cssText =
        "flex:1;min-width:84px;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:3px 6px;font-size:10.5px;" +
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
        bumpQuery(true);
      });

      propSel.addEventListener("change", () => {
        const parsed = parseFieldKey(propSel.value);
        row.category = parsed.category;
        row.property = parsed.property;
        if (!row.property) row.value = "";
        bumpQuery(false);
        populateSuggestions();
      });

      condSel.addEventListener("change", () => {
        row.condition = condSel.value;
        valInput.disabled = row.condition === "empty" || row.condition === "populated";
        valInput.style.opacity = valInput.disabled ? "0.45" : "1";
        if (valInput.disabled) {
          row.value = "";
          valInput.value = "";
        }
        bumpQuery(false);
      });

      const btnRem = doc.createElement("button");
      btnRem.type = "button";
      btnRem.textContent = "×";
      btnRem.setAttribute("aria-label", `Remove filter ${idx + 1}`);
      btnRem.style.cssText =
        "background:transparent;color:#94a3b8;border:none;font-size:13px;cursor:pointer;padding:0 4px;";
      btnRem.addEventListener("click", () => {
        filterRows.splice(idx, 1);
        if (filterRows.length === 0) filterRows.push(makeEmptyRow());
        renderFilterRows();
        bumpQuery(false);
      });

      line.append(propSel, condSel, valInput, dl, btnRem);
      filtersRowsWrap.appendChild(line);
    });
  }

  function renderGroupByControls() {
    const { allFields } = buildCatalogOptions();
    groupBody.innerHTML = "";

    groupBy.forEach((g, idx) => {
      const chip = doc.createElement("div");
      chip.style.cssText =
        "display:flex;align-items:center;gap:3px;background:#1e293b;border:1px solid #334155;border-radius:4px;padding:2px 4px;";

      const num = doc.createElement("span");
      num.textContent = String(idx + 1);
      num.style.cssText = "font-size:9.5px;color:#38bdf8;font-weight:700;";

      const sel = doc.createElement("select");
      sel.setAttribute("aria-label", `Group level ${idx + 1}`);
      sel.style.cssText = "background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:3px;padding:1px 3px;font-size:10.5px;max-width:125px;";
      const curKey = fieldKey(g.category, g.property);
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
        unavail.textContent = `(Unavailable) ${g.property}`;
        unavail.selected = true;
        sel.appendChild(unavail);
      }
      sel.addEventListener("change", () => {
        const parsed = parseFieldKey(sel.value);
        groupBy[idx] = parsed;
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
      btnAddLvl.style.cssText =
        "background:#1e293b;color:#7dd3fc;border:1px solid #334155;border-radius:4px;padding:2px 7px;font-size:10.5px;cursor:pointer;";
      btnAddLvl.addEventListener("click", () => {
        const used = new Set(groupBy.map((g) => fieldKey(g.category, g.property)));
        const nextField = allFields.find((f) => !used.has(f.key)) || { category: "Identity", property: "Model" };
        groupBy.push({ category: nextField.category, property: nextField.property });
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
        category: r.category,
        property: r.property,
        condition: r.condition,
        value: r.value,
      })),
      groupBy: groupBy.map((g) => ({ category: g.category, property: g.property })),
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
