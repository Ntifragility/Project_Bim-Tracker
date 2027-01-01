import { trayAxis, trayLengthSummary } from '../tagging/tray-query-dimensions.js';
import { createFamilyPanel } from './family-panel.js';
// src/ui/tag-finder-panel.js
// Revizto / Navisworks-style Buscador de TAGs + Classification Tree Map for Cable Tray Viewer.
//
// Two synced views inside one CAD-native floating panel:
//   1. Search (Flat List): instant multi-term search across TAG UNICO, PLANO, SUB_TIPO,
//      System, IFC Type, Name, GlobalId + dropdown filters + batch Select/Isolate/Hide/Focus.
//   2. Tree (Classification Tree Map): hierarchical grouping by PLANO, SYSTEM TAG, or SUB_TIPO
//      with bidirectional 3D selection checkboxes (select/unselect entire groups or individual
//      elements), indeterminate partial state, and per-group Isolate / Hide actions.

import {
  indexedTagItems,
  buildModelIdMapFromItems,
  groupItemsByField,
  toggleItemsInSelectionMap,
  resolveContextSelectionForItems,
} from '../tagging/tag-search.js';
import {
  CASCADING_ALL,
  CASCADING_ASSIGNED,
  CASCADING_UNASSIGNED,
  MAX_FIND_TAGS_ROWS,
  DEFAULT_FIND_TAGS_ROWS,
  deriveFindTagsColumns,
  formatCascadingCellValue,
  reorderCascadingRows,
  cascadingRowsToSearchSetDefinition,
  encodeFieldRef,
  decodeFieldRef,
  createTextMeasurer,
  createAsyncColumnSizer,
} from 'viewer-core';
import { attachPointerDrag } from 'ribbon-chrome';

const FILTER_ROW_PALETTE = [
  { name: 'blue', accent: '#0284c7', border: '#93c5fd', bg: '#eff6ff', activeBg: '#dbeafe', darkBg: 'rgba(2,132,199,0.16)', darkBorder: '#0284c7' },
  { name: 'emerald', accent: '#059669', border: '#6ee7b7', bg: '#ecfdf5', activeBg: '#d1fae5', darkBg: 'rgba(5,150,105,0.16)', darkBorder: '#10b981' },
  { name: 'violet', accent: '#7c3aed', border: '#c4b5fd', bg: '#f5f3ff', activeBg: '#ede9fe', darkBg: 'rgba(124,58,237,0.16)', darkBorder: '#8b5cf6' },
  { name: 'amber', accent: '#d97706', border: '#fcd34d', bg: '#fffbeb', activeBg: '#fef3c7', darkBg: 'rgba(217,119,6,0.16)', darkBorder: '#f59e0b' },
  { name: 'rose', accent: '#e11d48', border: '#fda4af', bg: '#fff1f2', activeBg: '#ffe4e6', darkBg: 'rgba(225,29,72,0.16)', darkBorder: '#f43f5e' },
  { name: 'indigo', accent: '#4f46e5', border: '#a5b4fc', bg: '#eef2ff', activeBg: '#e0e7ff', darkBg: 'rgba(79,70,229,0.16)', darkBorder: '#6366f1' },
];

const SIDEBAR_PINNED_GROUPS = ['CCP_TRAY_SYSTEM', 'Constraints', 'Dimensions', 'Identity Data'];
const SIDEBAR_PROP_ORDER = {
  CCP_TRAY_SYSTEM: ['CCP_Tag_Unico', 'SystemTag', 'Plano', 'Rev', 'SubTipo', 'EscAcc', 'Tension', 'TipoMaterial'],
  Constraints: ['Reference Level', 'Elevation'],
  Dimensions: ['Width', 'Height', 'Length'],
  'Identity Data': ['Entity', 'Name', 'GlobalId', 'Express ID', 'Model', 'Family', 'Type', 'IfcClass'],
};

function resolveSidebarGroupName(entry) {
  const ns = String(entry?.namespace || '').toLowerCase();
  const cat = String(entry?.category || '').trim();
  const catUpper = cat.toUpperCase();
  if (ns === 'engineering' || catUpper === 'CCP_TRAY_SYSTEM') return 'CCP_TRAY_SYSTEM';
  if (ns === 'dimensions' || catUpper === 'DIMENSIONS') return 'Dimensions';
  if (ns === 'identity' || catUpper === 'IDENTITY' || catUpper === 'IDENTITY DATA') return 'Identity Data';
  if (catUpper === 'CONSTRAINTS') return 'Constraints';
  return cat || 'Other';
}

function formatOriginSuffix(origin) {
  const lower = String(origin || '').toLowerCase();
  if (lower === 'type') return 'Type';
  if (lower === 'instance') return 'Instance';
  return '';
}

/**
 * Groups Find Tags filter catalog entries using the same category classification
 * and pinned group ordering as the left Properties sidebar (`CCP_TRAY_SYSTEM`,
 * `Constraints`, `Dimensions`, `Identity Data`, followed by native IFC psets).
 */
export function groupFilterCatalogBySidebarCategory(catalog = [], fallbackField = null) {
  const byGroup = new Map();
  const seenIds = new Set();

  const pushEntry = (entry) => {
    if (!entry) return;
    const fid = entry.fieldId || encodeFieldRef(entry);
    if (!fid || seenIds.has(fid)) return;
    seenIds.add(fid);
    const groupName = resolveSidebarGroupName(entry);
    if (!byGroup.has(groupName)) byGroup.set(groupName, []);
    byGroup.get(groupName).push({
      fieldId: fid,
      property: String(entry.property || ''),
      origin: String(entry.origin || ''),
      namespace: String(entry.namespace || ''),
      groupName,
    });
  };

  for (const entry of catalog || []) pushEntry(entry);
  if (fallbackField) pushEntry(fallbackField);

  const orderedGroupNames = Array.from(byGroup.keys()).sort((a, b) => {
    const ia = SIDEBAR_PINNED_GROUPS.indexOf(a);
    const ib = SIDEBAR_PINNED_GROUPS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, undefined, { sensitivity: 'base' });
  });

  return orderedGroupNames.map((groupName) => {
    const rawItems = byGroup.get(groupName) || [];
    const countByProp = new Map();
    const hasNormalizedByProp = new Map();
    for (const item of rawItems) {
      const key = item.property.toLowerCase();
      countByProp.set(key, (countByProp.get(key) || 0) + 1);
      if (item.origin === 'normalized' || item.origin === 'core') {
        hasNormalizedByProp.set(key, true);
      }
    }

    const propOrder = SIDEBAR_PROP_ORDER[groupName] || [];
    const items = rawItems
      .map((item) => {
        const key = item.property.toLowerCase();
        const isDuplicate = (countByProp.get(key) || 0) > 1;
        const originLabel = formatOriginSuffix(item.origin);
        let label = item.property;
        if (isDuplicate && originLabel) {
          label = hasNormalizedByProp.get(key)
            ? `${item.property} (Native · ${originLabel})`
            : `${item.property} (${originLabel})`;
        }
        return {
          fieldId: item.fieldId,
          property: item.property,
          label,
          fullLabel: `${groupName} › ${label}`,
        };
      })
      .sort((a, b) => {
        const ia = propOrder.findIndex((p) => p.toLowerCase() === a.property.toLowerCase());
        const ib = propOrder.findIndex((p) => p.toLowerCase() === b.property.toLowerCase());
        if (ia !== -1 && ib !== -1 && ia !== ib) return ia - ib;
        if (ia !== -1 && ib === -1) return -1;
        if (ia === -1 && ib !== -1) return 1;
        return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
      });

    return { name: groupName, items };
  });
}

export function initTagFinderPanel(ctx, dom, api, { rightSidebarHost = null } = {}) {
  if (typeof document === 'undefined') return null;

  let isOpen = false;
  let viewMode = 'tree'; // 'search' | 'tree' | 'family'
  let groupBy = 'plano'; // 'plano' | 'systemTag' | 'subTipo'
  let query = '';
  let cascadingRows = DEFAULT_FIND_TAGS_ROWS.map((r) => ({ ...r, field: { ...r.field } }));
  let activeColumns = deriveFindTagsColumns(cascadingRows);
  const textMeasurer = createTextMeasurer({ maxEntries: 8000 });
  const columnSizer = createAsyncColumnSizer({ batchSize: 400, measurer: textMeasurer });
  let matchedRecordsByKey = new Map();
  let lastMatchedRecords = null;
  let rowDragCleanups = [];
  let searchTableWrap = null;
  let lastResetNotice = '';
  let nextRowUid = 1;
  let searchDebounceTimer = null;
  let currentMatches = [];
  const expandedGroups = new Set(); // group keys expanded in Tree view
  let hostRef = null;
  let hostPane = null;
  let savedScrollTop = 0;

  const panel = document.createElement('div');
  panel.id = 'tray-tag-finder-panel';
  panel.style.cssText =
    'position:fixed;top:160px;right:14px;width:370px;max-height:calc(100vh - 200px);z-index:118;' +
    'display:none;flex-direction:column;gap:8px;background:rgba(15,23,42,0.96);color:#e2e8f0;' +
    'border:1px solid #334155;border-radius:8px;padding:10px;font:12px/1.35 system-ui,-apple-system,sans-serif;' +
    'box-shadow:0 14px 36px rgba(0,0,0,0.55);backdrop-filter:blur(8px);';

  for (const ev of ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'contextmenu']) {
    panel.addEventListener(ev, (e) => e.stopPropagation());
  }

  function positionBelowRibbon() {
    if (hostPane) return;
    const ribbon = document.getElementById('ribbon');
    const bottom = ribbon ? Math.ceil(ribbon.getBoundingClientRect().bottom) : 148;
    panel.style.top = `${Math.max(16, bottom + 10)}px`;
    panel.style.maxHeight = `calc(100vh - ${Math.max(60, bottom + 28)}px)`;
  }

  // Header + Mode Tabs ([ Tree ] [ Search ])
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
  const titleWrap = document.createElement('div');
  titleWrap.style.cssText = 'display:flex;align-items:center;gap:6px;';
  const titleEl = document.createElement('strong');
  titleEl.textContent = 'Find Tags';
  titleEl.style.cssText = 'font-size:12px;color:#f8fafc;letter-spacing:0.2px;';
  const countBadge = document.createElement('span');
  countBadge.style.cssText =
    'font-size:10px;padding:1px 6px;border-radius:10px;background:#1e293b;color:#38bdf8;' +
    'border:1px solid #334155;font-family:monospace;';
  titleWrap.append(titleEl, countBadge);

  const rightHeader = document.createElement('div');
  rightHeader.style.cssText = 'display:flex;align-items:center;gap:4px;';

  const modeSeg = document.createElement('div');
  modeSeg.style.cssText =
    'display:inline-flex;background:#0f172a;border:1px solid #334155;border-radius:5px;padding:1px;';
  const mkModeBtn = (label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText =
      'border:none;border-radius:4px;padding:2px 8px;font-size:10px;font-weight:600;cursor:pointer;';
    return b;
  };
  const btnModeTree = mkModeBtn('Tree');
  const btnModeSearch = mkModeBtn('Search');
  const btnFamily = mkModeBtn('Family');
  modeSeg.append(btnModeTree, btnModeSearch, btnFamily);

  const btnClose = document.createElement('button');
  btnClose.type = 'button';
  btnClose.textContent = '✕';
  btnClose.title = 'Close Tag Finder (Esc)';
  btnClose.style.cssText =
    'background:transparent;color:#94a3b8;border:none;font-size:13px;cursor:pointer;padding:2px 4px;';
  rightHeader.append(modeSeg, btnClose);
  header.append(titleWrap, rightHeader);

  // Search Input
  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = 'display:flex;gap:5px;';
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = 'Filter TAG, PLANO, SYSTEM, SUB_TIPO...';
  searchInput.style.cssText =
    'flex:1;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:5px;' +
    'padding:5px 8px;font:12px/1.2 system-ui,sans-serif;outline:none;';
  const btnReset = document.createElement('button');
  btnReset.type = 'button';
  btnReset.textContent = 'Reset';
  btnReset.title = 'Clear search and filters';
  btnReset.style.cssText =
    'background:#1e293b;color:#94a3b8;border:1px solid #334155;border-radius:5px;' +
    'padding:4px 8px;font-size:11px;cursor:pointer;';
  searchWrap.append(searchInput, btnReset);
  const scopeLabel = document.createElement('label');
  scopeLabel.style.cssText = 'display:flex;align-items:center;gap:5px;font-size:11px;cursor:pointer;';
  const includeHidden = document.createElement('input');
  includeHidden.type = 'checkbox';
  includeHidden.checked = false;
  const scopeText = document.createElement('span');
  scopeText.textContent = 'Include hidden';
  scopeLabel.append(includeHidden, scopeText);
  includeHidden.addEventListener('change', () => render());

  // Tree Group-By Strip ([ PLANO ] [ SYSTEM TAG ] [ SUB_TIPO ])
  const groupByRow = document.createElement('div');
  groupByRow.style.cssText = 'display:flex;align-items:center;gap:4px;';
  const groupLabel = document.createElement('span');
  groupLabel.textContent = 'Group by:';
  groupLabel.style.cssText = 'font-size:10px;color:#94a3b8;margin-right:2px;';
  const mkGroupBtn = (id, label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.groupBy = id;
    b.textContent = label;
    b.style.cssText =
      'flex:1;border-radius:4px;padding:3px 6px;font-size:10px;font-weight:700;cursor:pointer;white-space:nowrap;';
    return b;
  };
  const btnGroupPlano = mkGroupBtn('plano', 'PLANO');
  const btnGroupSystem = mkGroupBtn('systemTag', 'SYSTEM TAG');
  const btnGroupSubTipo = mkGroupBtn('subTipo', 'SUB_TIPO');
  groupByRow.append(groupLabel, btnGroupPlano, btnGroupSystem, btnGroupSubTipo);

  // Dynamic Cascading Property/Value Filter Rows (Search mode)
  const filterRow = document.createElement('div');
  filterRow.id = 'tf-cascading-filters';
  filterRow.style.cssText = 'display:flex;flex-direction:column;gap:4px;flex-shrink:0;';
  let filterAreaHeight = null; // null = auto up to default max; number = user-dragged height in px
  const DEFAULT_FILTER_MAX_HEIGHT = 220;
  const MIN_FILTER_HEIGHT = 60;
  const cascadingRowsBox = document.createElement('div');
  cascadingRowsBox.dataset.tfFiltersBox = 'true';
  cascadingRowsBox.style.cssText =
    `display:flex;flex-direction:column;gap:4px;max-height:${DEFAULT_FILTER_MAX_HEIGHT}px;min-height:${MIN_FILTER_HEIGHT}px;overflow-y:auto;`;
  const cascadingNotice = document.createElement('div');
  cascadingNotice.style.cssText = 'display:none;font-size:10.5px;color:#f59e0b;padding:1px 2px;';
  const cascadingBar = document.createElement('div');
  cascadingBar.style.cssText = 'display:flex;align-items:center;gap:4px;';
  const btnAddFilterRow = document.createElement('button');
  btnAddFilterRow.type = 'button';
  btnAddFilterRow.textContent = '+ Add Filter';
  btnAddFilterRow.title = 'Add another cascading property filter row';
  btnAddFilterRow.style.cssText =
    'flex:1;background:var(--rs-btn-bg,#1e293b);color:var(--rs-text,#e2e8f0);border:1px solid var(--rs-border,#475569);border-radius:3px;padding:3px 6px;font-size:11px;cursor:pointer;';
  const btnSaveFilterSet = document.createElement('button');
  btnSaveFilterSet.type = 'button';
  btnSaveFilterSet.textContent = 'Save as Set';
  btnSaveFilterSet.title = 'Save this Find Tags filter as a dynamic Search Set';
  btnSaveFilterSet.style.cssText =
    'flex:1;background:var(--rs-btn-bg,#1e293b);color:var(--rs-text,#e2e8f0);border:1px solid var(--rs-border,#475569);border-radius:3px;padding:3px 6px;font-size:11px;cursor:pointer;';
  cascadingBar.append(btnAddFilterRow, btnSaveFilterSet);

  // Vertical splitter to resize the filter area against the results table below
  const filterResizer = document.createElement('div');
  filterResizer.dataset.tfFilterResizer = 'true';
  filterResizer.setAttribute('role', 'separator');
  filterResizer.setAttribute('aria-orientation', 'horizontal');
  filterResizer.setAttribute('aria-label', 'Resize filters area');
  filterResizer.title = 'Drag to resize filter area (double-click to auto-fit)';
  filterResizer.style.cssText =
    'height:8px;display:flex;align-items:center;justify-content:center;cursor:ns-resize;user-select:none;flex-shrink:0;';
  const filterResizerGrip = document.createElement('span');
  filterResizerGrip.style.cssText =
    'width:36px;height:3px;border-radius:2px;background:var(--rs-border,#475569);pointer-events:none;transition:background 0.12s ease;';
  filterResizer.appendChild(filterResizerGrip);

  const getMaxFilterAreaHeight = () => {
    const panelH = panel.getBoundingClientRect?.().height || 640;
    return Math.max(120, Math.floor(panelH - 240));
  };

  const applyFilterAreaHeight = (px) => {
    if (px === null || px === undefined) {
      filterAreaHeight = null;
      cascadingRowsBox.style.height = '';
      cascadingRowsBox.style.maxHeight = `${DEFAULT_FILTER_MAX_HEIGHT}px`;
      return;
    }
    const clamped = Math.max(MIN_FILTER_HEIGHT, Math.min(getMaxFilterAreaHeight(), Math.round(px)));
    filterAreaHeight = clamped;
    cascadingRowsBox.style.height = `${clamped}px`;
    cascadingRowsBox.style.maxHeight = `${clamped}px`;
  };

  let resizeStartY = 0;
  let resizeStartH = DEFAULT_FILTER_MAX_HEIGHT;
  attachPointerDrag(filterResizer, {
    doc: document,
    onStart(e) {
      e?.stopPropagation?.();
      resizeStartY = e?.clientY ?? 0;
      resizeStartH = cascadingRowsBox.getBoundingClientRect?.().height || filterAreaHeight || DEFAULT_FILTER_MAX_HEIGHT;
      filterResizerGrip.style.background = 'var(--rs-accent,#0284c7)';
    },
    onMove(_e, { clientY }) {
      applyFilterAreaHeight(resizeStartH + (clientY - resizeStartY));
    },
    onEnd() {
      filterResizerGrip.style.background = 'var(--rs-border,#475569)';
    },
  });
  filterResizer.addEventListener('mouseenter', () => {
    filterResizerGrip.style.background = 'var(--rs-accent,#0284c7)';
  });
  filterResizer.addEventListener('mouseleave', () => {
    filterResizerGrip.style.background = 'var(--rs-border,#475569)';
  });
  filterResizer.addEventListener('dblclick', () => {
    const needed = cascadingRowsBox.scrollHeight || DEFAULT_FILTER_MAX_HEIGHT;
    if (filterAreaHeight !== null) {
      applyFilterAreaHeight(null);
    } else {
      applyFilterAreaHeight(needed);
    }
  });

  filterRow.append(cascadingRowsBox, cascadingNotice, cascadingBar, filterResizer);

  // Batch Action Bar (Revizto / Navisworks)
  const actionRow = document.createElement('div');
  actionRow.style.cssText = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;';
  const mkActionBtn = (label, title, accent = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.style.cssText = accent
      ? 'flex:1;background:#0284c7;color:#f8fafc;border:none;border-radius:4px;padding:4px 6px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;'
      : 'flex:1;background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:4px;padding:4px 6px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;';
    return b;
  };
  const btnSelectAll = mkActionBtn('Select All', 'Select all matching elements in 3D', true);
  const btnClearSel = mkActionBtn('Clear Sel', 'Unselect all elements in 3D');
  const btnIsolate = mkActionBtn('Isolate', 'Isolate all matching elements in 3D');
  const btnHide = mkActionBtn('Hide', 'Hide all matching elements in 3D');
  const btnFocus = mkActionBtn('Focus', 'Zoom camera to fit all matching elements');
  actionRow.append(btnSelectAll, btnClearSel, btnIsolate, btnHide, btnFocus);

  // Dynamic Flat Search Table Header (mounted inside horizontal scroll container in Search mode)
  const listHeader = document.createElement('div');
  listHeader.dataset.tfSearchHeader = 'true';
  listHeader.style.cssText =
    'position:sticky;top:0;z-index:2;display:grid;grid-template-columns:var(--tf-grid-cols,1.25fr 0.9fr 1fr);gap:0;padding:0;' +
    'font-size:10px;font-weight:700;color:#94a3b8;background:#0f172a;border-bottom:1px solid #334155;text-transform:uppercase;user-select:none;';

  // Scrollable Results / Tree Container
  const listEl = document.createElement('div');
  listEl.style.cssText = 'flex:1;overflow:auto;display:flex;flex-direction:column;gap:3px;min-height:140px;';

  const footerHint = document.createElement('div');
  footerHint.style.cssText = 'font-size:10px;color:#64748b;text-align:center;padding-top:2px;';

  const family = createFamilyPanel(ctx, api, mkActionBtn, countBadge);
  panel.append(header, family.root, searchWrap, scopeLabel, groupByRow, filterRow, actionRow, listEl, footerHint);
  (document.getElementById('app') || document.body).appendChild(panel);

  window.addEventListener('resize', () => {
    if (isOpen) {
      positionBelowRibbon();
      if (filterAreaHeight !== null) applyFilterAreaHeight(filterAreaHeight);
    }
  });
  if (typeof document !== 'undefined' && document.fonts?.addEventListener) {
    document.fonts.addEventListener('loadingdone', () => {
      textMeasurer.clear();
      if (isOpen && viewMode === 'search') recomputeSearchColumnLayout();
    });
  }
  window.addEventListener('rc:ribbon-collapse-changed', () => {
    if (isOpen) positionBelowRibbon();
  });

  function getAllSearchableItems() {
    if (typeof api.getAllAnnotatedElements === 'function') {
      return indexedTagItems(ctx.engine?.modelIndex, api.getAllAnnotatedElements(), { visibleOnly: !includeHidden.checked });
    }
    const byKey = new Map();
    const effective = api.getEffectiveTaggedElements?.() || [];
    for (const item of effective) {
      if (!item?.modelId || item.localId === undefined) continue;
      byKey.set(`${item.modelId}:${Number(item.localId)}`, item);
    }
    if (ctx.tagAssignments instanceof Map) {
      for (const [key, item] of ctx.tagAssignments.entries()) {
        if (!item || item.delete === true) continue;
        if (!byKey.has(key) && (item.plano || item.subTipo || item.systemTag)) {
          byKey.set(key, item);
        }
      }
    }
    return Array.from(byKey.values());
  }

  function isItemSelected(selMap, item) {
    const ids = selMap?.[item?.modelId];
    if (!ids) return false;
    const id = Number(item.localId);
    return ids instanceof Set ? ids.has(id) : Array.isArray(ids) ? ids.includes(id) : false;
  }

  async function applyNextSelectionMap(nextMap) {
    if (typeof api.applySelectionMap === 'function') {
      await api.applySelectionMap(nextMap, { source: 'tag-finder' });
      return;
    }
    const hasAny = Object.values(nextMap).some((s) => (s instanceof Set ? s.size : s?.length) > 0);
    ctx.pendingSelectionSource = 'tag-finder';
    try {
      if (!hasAny) {
        await ctx.highlighter?.clear?.('select');
      } else {
        await ctx.highlighter?.highlightByID?.('select', nextMap, true, false);
      }
    } finally {
      ctx.pendingSelectionSource = null;
    }
  }

  async function handleContextMenuForItems(event, items) {
    event.preventDefault();
    event.stopPropagation();
    const clientX = event.clientX;
    const clientY = event.clientY;
    const current = api.getSelectedModelIdMap?.() || {};
    const { changed, isEmpty, selectionMap } = resolveContextSelectionForItems(current, items);
    if (isEmpty) return;

    if (changed) {
      if (items.length === 1 && typeof api.selectElementFromUi === 'function') {
        await api.selectElementFromUi(items[0].modelId, Number(items[0].localId), {
          source: 'tag-finder',
          additive: false,
          zoom: false,
        });
      } else {
        await applyNextSelectionMap(selectionMap);
      }
      render();
    }

    api.openViewerContextMenu?.(clientX, clientY, {
      fallbackSelection: selectionMap,
    });
  }

  function recordToDisplayItem(rec) {
    const eng = rec?.properties?.CCP_TRAY_SYSTEM || {};
    const tag = String(eng.CCP_Tag_Unico ?? eng['UNIQUE TAG'] ?? '').trim();
    return {
      modelId: rec.modelId,
      localId: Number(rec.localId),
      elementTag: tag,
      systemTag: String(eng.SystemTag ?? eng['SYSTEM TAG'] ?? ''),
      plano: String(eng.Plano ?? eng.PLANO ?? ''),
      subTipo: String(eng.SubTipo ?? eng.SUB_TIPO ?? ''),
      tension: String(eng.Tension ?? eng.TENSION ?? ''),
      escAcc: String(eng.EscAcc ?? eng['ESC/ACC'] ?? ''),
      rev: String(eng.Rev ?? eng.REV ?? ''),
      name: String(rec.name || ''),
      globalId: String(rec.globalId || ''),
    };
  }

  function cleanupRowDrags() {
    for (const fn of rowDragCleanups) {
      try { fn(); } catch { /* ignore */ }
    }
    rowDragCleanups = [];
  }

  function applyComputedLayout(layout, { updateHost = true } = {}) {
    if (!layout || !layout.widths?.length) return;
    // minmax(Wpx, Wfr): guarantees full-text minimum width (horizontal scroll when overflowing)
    // while smoothly filling 100% of wider panels with zero dead space or cut-off borders.
    const gridTemplate = layout.widths.map((w) => `minmax(${w}px, ${w}fr)`).join(' ');
    if (searchTableWrap && typeof searchTableWrap.style?.setProperty === 'function') {
      searchTableWrap.style.setProperty('--tf-grid-cols', gridTemplate);
      searchTableWrap.style.setProperty('--tf-table-min-w', `${layout.totalTableWidth}px`);
    }
    if (typeof listHeader.style?.setProperty === 'function') {
      listHeader.style.setProperty('--tf-grid-cols', gridTemplate);
    }
    if (updateHost && hostPane && viewMode === 'search') {
      hostPane.setPreferredWidth?.(layout.preferredPanelWidth, { modeKey: 'search' });
    }
  }

  function recomputeSearchColumnLayout() {
    columnSizer.schedule(
      {
        columns: activeColumns,
        records: lastMatchedRecords,
        fallbackItems: lastMatchedRecords ? null : currentMatches,
      },
      (layout) => {
        applyComputedLayout(layout, { updateHost: true });
      },
    );
  }

  function renderSearchHeader(columns) {
    const isHosted = Boolean(hostPane);
    listHeader.className = isHosted ? 'rc-rs-tag-search-header' : '';
    if (isHosted) {
      listHeader.style.cssText = '';
    }
    listHeader.innerHTML = '';

    for (const col of columns) {
      const cell = document.createElement('div');
      cell.dataset.colId = col.colId;
      cell.className = isHosted ? 'rc-rs-tag-header-cell' : '';
      if (!isHosted) {
        cell.style.cssText =
          'display:flex;align-items:center;min-width:0;padding:4px 6px;overflow:hidden;';
      }

      const labelSpan = document.createElement('span');
      labelSpan.className = isHosted ? 'rc-rs-tag-header-label' : '';
      if (!isHosted) {
        labelSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;';
      }
      labelSpan.textContent = col.label;
      labelSpan.title = col.fullLabel || col.label;

      cell.append(labelSpan);
      listHeader.appendChild(cell);
    }
  }

  function renderCascadingControls(cascadingResult) {
    cleanupRowDrags();
    const isHostedMode = Boolean(hostPane);
    const catalog = [...(ctx.engine?.modelIndex?.getCustomFieldCatalog?.({ visibleOnly: !includeHidden.checked }) || [])];
    if (api.resolveTrayElementDimensions) {
      for (const property of ['Width', 'Length']) {
        catalog.push({namespace:'engineering', origin:'effective', category:'CCP_TRAY_SYSTEM', property});
      }
    }
    cascadingRowsBox.innerHTML = '';

    const atMaxRows = cascadingRows.length >= MAX_FIND_TAGS_ROWS;
    btnAddFilterRow.disabled = atMaxRows;
    btnAddFilterRow.textContent = atMaxRows ? `+ Add Filter (${MAX_FIND_TAGS_ROWS}/${MAX_FIND_TAGS_ROWS})` : '+ Add Filter';
    btnAddFilterRow.title = atMaxRows
      ? `Maximum ${MAX_FIND_TAGS_ROWS} cascading filters reached. Remove a filter to add another.`
      : 'Add another cascading property filter row';

    for (let i = 0; i < cascadingRows.length; i += 1) {
      const row = cascadingRows[i];
      const optsInfo = cascadingResult.rowOptions[i] || {
        totalCount: 0,
        assignedCount: 0,
        unassignedCount: 0,
        values: [],
        truncated: false,
      };
      const rowEl = document.createElement('div');
      rowEl.dataset.cascadingRow = row.id;
      rowEl.dataset.rowIndex = String(i);
      const palette = FILTER_ROW_PALETTE[i % FILTER_ROW_PALETTE.length];
      const isFilterActive = (row.value ?? CASCADING_ALL) !== CASCADING_ALL;
      rowEl.dataset.filterColor = palette.name;
      rowEl.dataset.filterActive = isFilterActive ? 'true' : 'false';
      rowEl.style.cssText = isHostedMode
        ? `display:flex;flex-direction:column;gap:3px;padding:4px 5px;border:1px solid ${palette.border};border-left:3px solid ${palette.accent};border-radius:3px;background:${isFilterActive ? palette.activeBg : palette.bg};`
        : `display:flex;flex-direction:column;gap:3px;padding:4px 5px;border:1px solid ${palette.darkBorder};border-left:3px solid ${palette.accent};border-radius:4px;background:${palette.darkBg};`;

      const line1 = document.createElement('div');
      line1.style.cssText = 'display:flex;align-items:center;gap:3px;min-width:0;';

      const dragHandle = document.createElement('span');
      dragHandle.className = isHostedMode ? 'rc-rs-row-drag-handle' : '';
      if (!isHostedMode) {
        dragHandle.style.cssText =
          'width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;cursor:grab;color:#94a3b8;user-select:none;flex-shrink:0;font-size:11px;';
      }
      dragHandle.dataset.rowDragHandle = row.id;
      dragHandle.textContent = '⋮⋮';
      dragHandle.title = 'Drag to reorder filter';
      dragHandle.setAttribute('aria-label', `Drag to reorder filter ${i + 1}`);

      let dragTargetIdx = i;
      const clearDropIndicators = () => {
        for (const ch of cascadingRowsBox.children || []) {
          ch.style.borderTop = '';
          ch.style.borderBottom = '';
          ch.style.opacity = '';
        }
      };
      const destroyRowDrag = attachPointerDrag(dragHandle, {
        doc: document,
        onStart(e) {
          e?.stopPropagation?.();
          dragTargetIdx = i;
          rowEl.style.opacity = '0.55';
        },
        onMove(_e, { clientY }) {
          const children = cascadingRowsBox.children || [];
          let nextIdx = i;
          for (let k = 0; k < children.length; k += 1) {
            const rect = children[k].getBoundingClientRect?.();
            if (!rect || !rect.height) continue;
            const midY = rect.top + rect.height / 2;
            if (clientY >= midY) nextIdx = k;
            else {
              nextIdx = k;
              break;
            }
          }
          dragTargetIdx = Math.max(0, Math.min(children.length - 1, nextIdx));
          clearDropIndicators();
          rowEl.style.opacity = '0.55';
          const targetEl = children[dragTargetIdx];
          if (targetEl && dragTargetIdx !== i) {
            if (dragTargetIdx < i) targetEl.style.borderTop = '2px solid var(--rs-accent, #38bdf8)';
            else targetEl.style.borderBottom = '2px solid var(--rs-accent, #38bdf8)';
          }
        },
        onEnd(_e, { cancelled }) {
          clearDropIndicators();
          if (!cancelled && dragTargetIdx !== i) {
            cascadingRows = reorderCascadingRows(cascadingRows, i, dragTargetIdx);
            render();
          }
        },
      });
      rowDragCleanups.push(destroyRowDrag);

      const fieldSel = document.createElement('select');
      fieldSel.className = isHostedMode ? 'rc-rs-select' : '';
      fieldSel.style.cssText = isHostedMode
        ? 'flex:1;min-width:0;'
        : 'flex:1;min-width:0;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:3px;padding:2px 4px;font-size:11px;';
      fieldSel.setAttribute('aria-label', `Filter ${i + 1} property`);

      const currentFieldId = row.fieldId || encodeFieldRef(row.field);
      const groupedCatalog = groupFilterCatalogBySidebarCategory(catalog, row.field);
      const fullLabelById = new Map();
      for (const group of groupedCatalog) {
        const og = document.createElement('optgroup');
        og.label = group.name;
        for (const item of group.items) {
          const o = document.createElement('option');
          o.value = item.fieldId;
          const axis = trayAxis({ category: group.name, property: item.property });
          o.textContent = item.label + (axis === 'Length' ? ' (m)' : axis === 'Width' ? ' (mm)' : '');
          fullLabelById.set(item.fieldId, item.fullLabel);
          og.appendChild(o);
        }
        fieldSel.appendChild(og);
      }
      fieldSel.value = currentFieldId;
      fieldSel.title = fullLabelById.get(currentFieldId) || fieldSel.selectedOptions?.[0]?.textContent || '';
      fieldSel.addEventListener('change', () => {
        const decoded = decodeFieldRef(fieldSel.value);
        cascadingRows[i] = {
          ...cascadingRows[i],
          field: decoded || row.field,
          fieldId: fieldSel.value,
          value: CASCADING_ALL,
        };
        render();
      });

      const mkMini = (txt, title, disabled, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = txt;
        b.title = title;
        b.disabled = disabled;
        b.className = isHostedMode ? 'rc-rs-btn' : '';
        b.style.cssText = isHostedMode
          ? 'width:22px;height:22px;padding:0;flex-shrink:0;'
          : 'width:20px;height:20px;padding:0;background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:3px;font-size:10px;cursor:pointer;flex-shrink:0;';
        b.addEventListener('click', onClick);
        return b;
      };

      const btnUp = mkMini('↑', 'Move filter up', i === 0, () => {
        if (i === 0) return;
        cascadingRows = reorderCascadingRows(cascadingRows, i, i - 1);
        render();
      });
      const btnDown = mkMini('↓', 'Move filter down', i === cascadingRows.length - 1, () => {
        if (i >= cascadingRows.length - 1) return;
        cascadingRows = reorderCascadingRows(cascadingRows, i, i + 1);
        render();
      });
      const btnDel = mkMini('×', 'Remove filter row', cascadingRows.length <= 1, () => {
        if (cascadingRows.length <= 1) return;
        cascadingRows = cascadingRows.filter((_, idx) => idx !== i);
        render();
      });

      line1.append(dragHandle, fieldSel, btnUp, btnDown, btnDel);

      const valSel = document.createElement('select');
      valSel.className = isHostedMode ? 'rc-rs-select' : '';
      valSel.style.cssText = isHostedMode
        ? `width:100%;min-width:0;${isFilterActive ? `border-color:${palette.accent};font-weight:600;` : ''}`
        : `width:100%;min-width:0;background:#0f172a;color:#f8fafc;border:1px solid ${isFilterActive ? palette.accent : '#475569'};border-radius:3px;padding:2px 4px;font-size:11px;`;
      valSel.setAttribute('aria-label', `Filter ${i + 1} value`);

      const addOpt = (val, label) => {
        const o = document.createElement('option');
        o.value = val;
        o.textContent = label;
        valSel.appendChild(o);
      };
      addOpt(CASCADING_ALL, `All (${optsInfo.totalCount})`);
      addOpt(CASCADING_ASSIGNED, `Assigned (${optsInfo.assignedCount})`);
      addOpt(CASCADING_UNASSIGNED, `Unassigned (${optsInfo.unassignedCount})`);
      for (const item of optsInfo.values) {
        addOpt(item.value, `${item.value} (${item.count})`);
      }
      if (optsInfo.truncated) {
        const moreOpt = document.createElement('option');
        moreOpt.disabled = true;
        moreOpt.textContent = `… showing first ${optsInfo.values.length} of ${optsInfo.totalDistinctValues}`;
        valSel.appendChild(moreOpt);
      }
      valSel.value = row.value ?? CASCADING_ALL;
      valSel.title = valSel.selectedOptions?.[0]?.textContent || '';
      valSel.addEventListener('change', () => {
        cascadingRows[i] = { ...cascadingRows[i], value: valSel.value };
        render();
      });

      rowEl.append(line1, valSel);
      cascadingRowsBox.appendChild(rowEl);
    }

    if (lastResetNotice) {
      cascadingNotice.textContent = lastResetNotice;
      cascadingNotice.style.display = 'block';
    } else {
      cascadingNotice.style.display = 'none';
    }
  }

  function renderTreeView(matches) {
    const groups = groupItemsByField(matches, groupBy);
    const selMap = api.getSelectedModelIdMap?.() || {};

    const isHosted = Boolean(hostPane);
    let maxTreePreferredPx = 276;
    const grpFont = '600 12px "Segoe UI", system-ui, -apple-system, sans-serif';
    const childFont = '500 12px "Segoe UI", system-ui, -apple-system, sans-serif';
    for (const grp of groups) {
      const grpW = 148 + textMeasurer.measure(grp.label || '', grpFont);
      if (grpW > maxTreePreferredPx) maxTreePreferredPx = grpW;
      const grpWrap = document.createElement('div');
      grpWrap.style.cssText = isHosted
        ? 'border-bottom:1px solid var(--rs-border);background:var(--rs-bg);overflow:hidden;'
        : 'border:1px solid #334155;border-radius:5px;background:rgba(30,41,59,0.45);overflow:hidden;';

      const selectedInGroup = grp.items.filter((it) => isItemSelected(selMap, it)).length;
      const allSelected = selectedInGroup === grp.items.length && grp.items.length > 0;
      const someSelected = selectedInGroup > 0 && selectedInGroup < grp.items.length;
      const isExpanded = expandedGroups.has(grp.key);

      const grpHeader = document.createElement('div');
      grpHeader.dataset.tagGroup = grp.key;
      grpHeader.style.cssText = isHosted
        ? 'display:flex;align-items:center;gap:5px;min-height:23px;padding:1px 6px;cursor:pointer;background:var(--rs-chrome);color:var(--rs-text);user-select:none;'
        : 'display:flex;align-items:center;gap:6px;padding:5px 7px;cursor:pointer;background:rgba(30,41,59,0.85);user-select:none;';

      const arrow = document.createElement('span');
      if (isHosted) {
        arrow.className = 'rc-rs-disclosure-box';
        arrow.textContent = isExpanded ? '−' : '+';
      } else {
        arrow.textContent = isExpanded ? '▼' : '▶';
        arrow.style.cssText = 'font-size:9px;color:#94a3b8;width:10px;text-align:center;';
      }

      const grpCheck = document.createElement('input');
      grpCheck.type = 'checkbox';
      grpCheck.checked = allSelected;
      grpCheck.indeterminate = someSelected;
      grpCheck.title = allSelected ? 'Unselect all in this group' : 'Select all in this group';
      grpCheck.style.cssText = 'cursor:pointer;accent-color:#38bdf8;';
      grpCheck.addEventListener('click', (e) => e.stopPropagation());
      grpCheck.addEventListener('change', async () => {
        const current = api.getSelectedModelIdMap?.() || {};
        const nextMap = toggleItemsInSelectionMap(current, grp.items, grpCheck.checked);
        await applyNextSelectionMap(nextMap);
        render();
      });

      const grpTitle = document.createElement('span');
      grpTitle.textContent = grp.label;
      grpTitle.title = `${grp.label} (${grp.items.length} elements)`;
      grpTitle.style.cssText = isHosted
        ? `flex:1;font-weight:600;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${grp.isUnassigned ? 'var(--rs-muted)' : 'var(--rs-text)'};`
        : `flex:1;font-weight:700;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${grp.isUnassigned ? '#94a3b8' : '#f8fafc'};`;

      const grpCount = document.createElement('span');
      grpCount.textContent = selectedInGroup > 0 ? `${selectedInGroup}/${grp.items.length}` : String(grp.items.length);
      grpCount.style.cssText = isHosted
        ? `font:500 11px/1 "Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums;color:${selectedInGroup > 0 ? 'var(--rs-accent)' : 'var(--rs-muted)'};padding:0 4px;`
        : `font:600 10px/1 monospace;padding:2px 5px;border-radius:8px;background:#0f172a;color:${selectedInGroup > 0 ? '#38bdf8' : '#94a3b8'};`;

      const mkTinyBtn = (txt, title, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = txt;
        b.title = title;
        b.style.cssText = isHosted
          ? 'background:var(--rs-btn-bg);color:var(--rs-text);border:1px solid var(--rs-border);border-radius:0;padding:1px 5px;font-size:10px;cursor:pointer;'
          : 'background:#0f172a;color:#cbd5e1;border:1px solid #475569;border-radius:3px;padding:1px 5px;font-size:9px;font-weight:600;cursor:pointer;';
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          onClick();
        });
        return b;
      };

      const btnGrpIso = mkTinyBtn('Iso', `Isolate ${grp.label}`, async () => {
        await ctx.engine?.isolation?.isolate?.(buildModelIdMapFromItems(grp.items), { mode: 'ghost' });
      });
      const btnGrpHide = mkTinyBtn('Hide', `Hide ${grp.label}`, async () => {
        await ctx.engine?.visibility?.hideSelection?.(buildModelIdMapFromItems(grp.items));
      });

      grpHeader.addEventListener('click', () => {
        if (expandedGroups.has(grp.key)) expandedGroups.delete(grp.key);
        else expandedGroups.add(grp.key);
        render();
      });
      grpHeader.addEventListener('contextmenu', (e) => {
        void handleContextMenuForItems(e, grp.items);
      });

      grpHeader.append(arrow, grpCheck, grpTitle, grpCount, btnGrpIso, btnGrpHide);
      grpWrap.appendChild(grpHeader);

      if (isExpanded) {
        const childrenBox = document.createElement('div');
        childrenBox.style.cssText = 'display:flex;flex-direction:column;gap:1px;padding:3px 6px 5px 18px;';

        const cap = Math.min(grp.items.length, 200);
        for (let i = 0; i < cap; i++) {
          const item = grp.items[i];
          const checked = isItemSelected(selMap, item);
          const childRow = document.createElement('div');
          childRow.dataset.tagRow = 'tree';
          childRow.dataset.modelId = item.modelId;
          childRow.dataset.localId = String(item.localId);
          childRow.dataset.selected = checked ? 'true' : 'false';
          childRow.style.cssText = isHosted
            ? `display:flex;align-items:center;gap:6px;min-height:22px;padding:1px 5px;cursor:pointer;background:${checked ? 'var(--rs-selected)' : 'transparent'};color:${checked ? 'var(--rs-selected-text)' : 'var(--rs-text)'};`
            : `display:flex;align-items:center;gap:6px;padding:3px 5px;border-radius:3px;cursor:pointer;background:${checked ? 'rgba(56,189,248,0.18)' : 'transparent'};`;

          const itemCheck = document.createElement('input');
          itemCheck.type = 'checkbox';
          itemCheck.checked = checked;
          itemCheck.style.cssText = 'cursor:pointer;accent-color:var(--rs-accent,#38bdf8);';
          itemCheck.addEventListener('click', (e) => e.stopPropagation());
          itemCheck.addEventListener('change', async () => {
            const current = api.getSelectedModelIdMap?.() || {};
            const nextMap = toggleItemsInSelectionMap(current, [item], itemCheck.checked);
            await applyNextSelectionMap(nextMap);
            render();
          });

          const tagSpan = document.createElement('span');
          tagSpan.textContent = item.elementTag || `#${item.localId}`;
          tagSpan.style.cssText = isHosted
            ? 'font:500 12px/1.2 "Segoe UI",system-ui,sans-serif;color:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
            : 'font:700 11px/1.2 monospace;color:#7dd3fc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';

          const metaSpan = document.createElement('span');
          const secondary = groupBy === 'plano'
            ? (item.subTipo || item.systemTag || '')
            : (item.plano || item.subTipo || '');
          metaSpan.textContent = secondary;
          metaSpan.style.cssText = isHosted
            ? 'margin-left:auto;font-size:11px;color:var(--rs-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:130px;'
            : 'margin-left:auto;font-size:10px;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:130px;';

          childRow.addEventListener('click', async () => {
            const current = api.getSelectedModelIdMap?.() || {};
            const nextMap = toggleItemsInSelectionMap(current, [item], !checked);
            await applyNextSelectionMap(nextMap);
            render();
          });
          childRow.addEventListener('dblclick', async () => {
            await api.selectElementFromUi?.(item.modelId, Number(item.localId), {
              source: 'tag-finder',
              additive: false,
              zoom: true,
            });
          });
          childRow.addEventListener('contextmenu', (e) => {
            void handleContextMenuForItems(e, [item]);
          });

          childRow.append(itemCheck, tagSpan, metaSpan);
          childrenBox.appendChild(childRow);
          const childW = 68 + textMeasurer.measure(tagSpan.textContent || '', childFont) +
            (secondary ? textMeasurer.measure(secondary, childFont) + 16 : 0);
          if (childW > maxTreePreferredPx) maxTreePreferredPx = childW;
        }

        if (grp.items.length > cap) {
          const more = document.createElement('div');
          more.textContent = `Showing ${cap} of ${grp.items.length} elements in group.`;
          more.style.cssText = 'font-size:10px;color:#64748b;padding:3px 4px;';
          childrenBox.appendChild(more);
        }

        grpWrap.appendChild(childrenBox);
      }

      listEl.appendChild(grpWrap);
    }

    if (isHosted) {
      hostPane.setPreferredWidth?.(Math.ceil(maxTreePreferredPx), { modeKey: 'tree' });
    }
  }

  function renderFlatSearchView(matches) {
    const selMap = api.getSelectedModelIdMap?.() || {};
    const isHosted = Boolean(hostPane);

    searchTableWrap = document.createElement('div');
    searchTableWrap.dataset.tfSearchTable = 'true';
    if (isHosted) {
      searchTableWrap.className = 'rc-rs-tag-search-table';
    } else {
      searchTableWrap.style.cssText =
        'display:flex;flex-direction:column;min-width:max(100%,var(--tf-table-min-w,100%));width:max(100%,var(--tf-table-min-w,100%));';
    }

    renderSearchHeader(activeColumns);
    searchTableWrap.appendChild(listHeader);

    const cap = Math.min(matches.length, 300);
    for (let i = 0; i < cap; i++) {
      const item = matches[i];
      const rec = matchedRecordsByKey.get(`${item.modelId}:${Number(item.localId)}`) || null;
      const isSelected = isItemSelected(selMap, item);
      const row = document.createElement('div');
      row.dataset.tagRow = 'search';
      row.dataset.modelId = item.modelId;
      row.dataset.localId = String(item.localId);
      row.dataset.selected = isSelected ? 'true' : 'false';
      row.tabIndex = 0;

      if (isHosted) {
        row.className = 'rc-rs-tag-search-row';
      } else {
        const baseBg = isSelected ? 'rgba(56,189,248,0.22)' : 'rgba(30,41,59,0.55)';
        const baseBorder = isSelected ? 'rgba(56,189,248,0.55)' : 'transparent';
        row.style.cssText =
          'display:grid;grid-template-columns:var(--tf-grid-cols,1.25fr 0.9fr 1fr);gap:0;padding:0;border-radius:4px;' +
          `cursor:pointer;background:${baseBg};border:1px solid ${baseBorder};align-items:center;`;
        row.addEventListener('mouseenter', () => {
          row.style.background = isSelected ? 'rgba(56,189,248,0.28)' : 'rgba(56,189,248,0.16)';
          row.style.borderColor = 'rgba(56,189,248,0.65)';
        });
        row.addEventListener('mouseleave', () => {
          row.style.background = baseBg;
          row.style.borderColor = baseBorder;
        });
      }

      for (const col of activeColumns) {
        const cell = document.createElement('span');
        const val = formatCascadingCellValue(rec, col, item);
        cell.textContent = val;
        cell.dataset.colId = col.colId;
        cell.title = col.isIdentity
          ? `${val} (${rec?.category || item.type || 'IFC'})`
          : `${col.fullLabel || col.label}: ${val}`;

        if (isHosted) {
          cell.className = col.isIdentity ? 'rc-rs-tag-cell' : 'rc-rs-meta-cell';
        } else {
          cell.style.cssText = col.isIdentity
            ? 'font:700 11px/1.2 monospace;color:#7dd3fc;padding:5px 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;'
            : 'font-size:11px;color:#e2e8f0;padding:5px 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;';
        }
        row.appendChild(cell);
      }

      row.addEventListener('click', (e) => {
        const additive = Boolean(e.ctrlKey || e.metaKey || e.shiftKey);
        void api.selectElementFromUi?.(item.modelId, Number(item.localId), {
          source: 'tag-finder',
          additive,
          zoom: false,
        });
      });

      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          row.click();
        }
      });

      row.addEventListener('dblclick', () => {
        void api.selectElementFromUi?.(item.modelId, Number(item.localId), {
          source: 'tag-finder',
          additive: false,
          zoom: true,
        });
      });

      row.addEventListener('contextmenu', (e) => {
        void handleContextMenuForItems(e, [item]);
      });

      searchTableWrap.appendChild(row);
    }

    if (matches.length > cap) {
      const more = document.createElement('div');
      more.textContent = `Showing first ${cap} of ${matches.length} matches. Refine search to narrow results.`;
      more.style.cssText = 'padding:6px;text-align:center;color:var(--rs-muted,#94a3b8);font-size:10px;';
      searchTableWrap.appendChild(more);
    }

    if (lastMatchedRecords && activeColumns.some(col => trayAxis(col.field) === 'Length')) {
      const summary = document.createElement('div');
      summary.style.cssText = 'padding:5px 6px;font-size:11px;font-weight:600;';
      summary.textContent = trayLengthSummary(lastMatchedRecords);
      listEl.appendChild(summary);
    }
    listEl.appendChild(searchTableWrap);
    recomputeSearchColumnLayout();
  }

  function render() {
    panel.style.display = isOpen ? 'flex' : 'none';
    const isFamily = viewMode === 'family';
    family.root.style.display = isOpen && isFamily ? 'flex' : 'none';
    if (!isOpen) return;
    if (hostPane) hostPane.setContentMode?.(viewMode);
    positionBelowRibbon();
    const isHostedMode = Boolean(hostPane);
    const activeBg = isHostedMode ? 'var(--rs-selected)' : '#0284c7';
    const activeFg = isHostedMode ? 'var(--rs-selected-text)' : '#f8fafc';
    const idleBg = isHostedMode ? 'transparent' : 'transparent';
    const idleFg = isHostedMode ? 'var(--rs-text)' : '#94a3b8';

    btnFamily.style.background = isFamily ? activeBg : idleBg;
    btnFamily.style.color = isFamily ? activeFg : idleFg;
    for (const el of [searchWrap,scopeLabel,actionRow,listEl]) el.style.display = isFamily ? 'none' : 'flex';
    footerHint.style.display = isFamily ? 'none' : '';
    if (isFamily) {
      for (const el of [groupByRow,filterRow,listHeader]) el.style.display = 'none';
      btnModeSearch.style.background = btnModeTree.style.background = idleBg;
      btnModeSearch.style.color = btnModeTree.style.color = idleFg;
      family.render();
      if (hostPane) {
        let famW = 300;
        const famFont = '400 12px "Segoe UI", system-ui, -apple-system, sans-serif';
        for (const ch of family.root.children || []) {
          const txt = String(ch.textContent || '');
          if (txt && txt.length < 120) {
            const w = textMeasurer.measure(txt, famFont) + 36;
            if (w > famW) famW = Math.min(w, 460);
          }
        }
        hostPane.setPreferredWidth?.(Math.ceil(famW), { modeKey: 'family' });
      }
      return;
    }

    // Update mode toggle pills
    const isTree = viewMode === 'tree';
    btnModeTree.style.background = isTree ? activeBg : idleBg;
    btnModeTree.style.color = isTree ? activeFg : idleFg;
    btnModeSearch.style.background = !isTree ? activeBg : idleBg;
    btnModeSearch.style.color = !isTree ? activeFg : idleFg;

    groupByRow.style.display = isTree ? 'flex' : 'none';
    filterRow.style.display = isTree ? 'none' : 'flex';
    listHeader.style.display = isTree ? 'none' : 'grid';
    footerHint.textContent = isTree
      ? 'Check groups/items to select  ·  Right-click: Focus / Actions  ·  Double-click: Zoom'
      : 'Click: Select  ·  Right-click: Focus / Actions  ·  Double-click: Zoom';

    for (const b of [btnGroupPlano, btnGroupSystem, btnGroupSubTipo]) {
      const active = b.dataset.groupBy === groupBy;
      if (isHostedMode) {
        b.style.background = active ? 'var(--rs-selected)' : 'var(--rs-btn-bg)';
        b.style.color = active ? 'var(--rs-selected-text)' : 'var(--rs-text)';
        b.style.border = active ? '1px solid var(--rs-accent)' : '1px solid var(--rs-border)';
      } else {
        b.style.background = active ? '#0f766e' : '#1e293b';
        b.style.color = active ? '#f0fdfa' : '#94a3b8';
        b.style.border = active ? '1px solid #2dd4bf' : '1px solid #334155';
      }
    }

    const activeRows = isTree ? [] : cascadingRows;
    let cascadingResult;
    if (typeof ctx.engine?.modelIndex?.getCascadingFilterResult === 'function') {
      cascadingResult = ctx.engine.modelIndex.getCascadingFilterResult({
        freeText: query,
        rows: activeRows,
        maxOptions: 250,
        visibleOnly: !includeHidden.checked,
        isItemVisible: ctx.engine.visibility?.isItemVisible?.bind(ctx.engine.visibility),
      });
    } else {
      const fallbackItems = getAllSearchableItems().filter(item =>
        includeHidden.checked || ctx.engine?.visibility?.isItemVisible?.(item.modelId, item.localId) !== false);
      const qLower = String(query || '').trim().toLowerCase();
      const matched = qLower
        ? fallbackItems.filter((it) => `${it.elementTag} ${it.plano} ${it.subTipo} ${it.systemTag}`.toLowerCase().includes(qLower))
        : fallbackItems;
      cascadingResult = {
        baseCount: fallbackItems.length,
        matchedRecords: null,
        fallbackItems: matched,
        matchedKeys: matched.map((it) => `${it.modelId}:${it.localId}`),
        rowOptions: [],
        normalizedRows: activeRows,
        resetRowIds: [],
      };
    }

    if (!isTree) {
      if (cascadingResult.resetRowIds?.length > 0) {
        cascadingRows = cascadingResult.normalizedRows.map((r) => ({ ...r }));
        lastResetNotice = `Reset ${cascadingResult.resetRowIds.length} downstream filter(s) to All.`;
      } else {
        lastResetNotice = '';
      }
      activeColumns = deriveFindTagsColumns(cascadingResult.normalizedRows || cascadingRows);
      for (const col of activeColumns) {
        const axis = trayAxis(col.field);
        if (axis) col.label += axis === 'Length' ? ' (m)' : ' (mm)';
      }
      renderCascadingControls(cascadingResult);
    }

    matchedRecordsByKey = new Map();
    if (Array.isArray(cascadingResult.matchedRecords)) {
      lastMatchedRecords = cascadingResult.matchedRecords;
      for (const rec of cascadingResult.matchedRecords) {
        matchedRecordsByKey.set(`${rec.modelId}:${Number(rec.localId)}`, rec);
      }
      currentMatches = cascadingResult.matchedRecords.map(recordToDisplayItem);
    } else {
      lastMatchedRecords = null;
      currentMatches = cascadingResult.fallbackItems || [];
    }
    const totalVisibleBase = cascadingResult.baseCount;

    const isHosted = Boolean(hostPane);
    if (isHosted) {
      hostPane.setTitle('Find Tags', `(${currentMatches.length})`);
    }
    countBadge.textContent = `${currentMatches.length} / ${totalVisibleBase}`;

    const hasMatches = currentMatches.length > 0;
    btnSelectAll.textContent = `Select (${currentMatches.length})`;
    for (const b of [btnSelectAll, btnIsolate, btnHide, btnFocus]) {
      b.disabled = !hasMatches;
      b.style.opacity = hasMatches ? '1' : '0.45';
    }

    searchTableWrap = null;
    listEl.innerHTML = '';
    if (!hasMatches) {
      if (!isTree) {
        searchTableWrap = document.createElement('div');
        searchTableWrap.dataset.tfSearchTable = 'true';
        if (isHosted) searchTableWrap.className = 'rc-rs-tag-search-table';
        renderSearchHeader(activeColumns);
        searchTableWrap.appendChild(listHeader);
        listEl.appendChild(searchTableWrap);
        recomputeSearchColumnLayout();
      } else if (isHosted) {
        hostPane.setPreferredWidth?.(276, { modeKey: 'tree' });
      }
      const empty = document.createElement('div');
      empty.textContent = totalVisibleBase === 0
        ? (includeHidden.checked ? 'No matching elements.' : 'No visible matches. Try Include hidden.')
        : 'No elements match the current cascading filters.';
      empty.style.cssText = 'padding:18px 8px;text-align:center;color:var(--rs-muted,#64748b);font-size:11px;';
      listEl.appendChild(empty);
      return;
    }

    if (isTree) renderTreeView(currentMatches);
    else renderFlatSearchView(currentMatches);
  }

  // Event wiring
  btnFamily.onclick = () => {
    viewMode = 'family';
    family.capture();
    render();
  };
  btnModeTree.addEventListener('click', () => { viewMode = 'tree'; render(); });
  btnModeSearch.addEventListener('click', () => { viewMode = 'search'; render(); });
  for (const b of [btnGroupPlano, btnGroupSystem, btnGroupSubTipo]) {
    b.addEventListener('click', () => {
      groupBy = b.dataset.groupBy;
      render();
    });
  }

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      render();
    }, 100);
  });

  btnAddFilterRow.addEventListener('click', () => {
    if (cascadingRows.length >= MAX_FIND_TAGS_ROWS) return;
    const catalog = ctx.engine?.modelIndex?.getCustomFieldCatalog?.({ visibleOnly: !includeHidden.checked }) || [];
    const usedIds = new Set(cascadingRows.map((r) => r.fieldId || encodeFieldRef(r.field)));
    const nextField = catalog.find((c) => !usedIds.has(c.fieldId || encodeFieldRef(c))) || catalog[0] || {
      namespace: 'identity',
      origin: 'core',
      category: 'Identity',
      property: 'Family',
    };
    cascadingRows = [
      ...cascadingRows,
      {
        id: `row-dyn-${nextRowUid++}`,
        field: {
          namespace: nextField.namespace,
          origin: nextField.origin,
          category: nextField.category,
          property: nextField.property,
        },
        fieldId: nextField.fieldId || encodeFieldRef(nextField),
        value: CASCADING_ALL,
      },
    ];
    render();
  });

  btnSaveFilterSet.addEventListener('click', async () => {
    const def = cascadingRowsToSearchSetDefinition(cascadingRows, query);
    if (def.rules.length === 0 && !def.filterText) return;
    const defaultName = `Find Tags (${currentMatches.length})`;
    const name = typeof window?.prompt === 'function' ? window.prompt('Save Search Set name:', defaultName) : defaultName;
    if (name === null) return;
    try {
      await ctx.engine?.modelIndex?.saveSearchSet?.({
        name: name.trim() || defaultName,
        rules: def.rules,
        toleranceMm: def.toleranceMm,
        matchCase: def.matchCase,
        scopeKeys: def.scopeKeys,
        filterText: def.filterText,
      });
      api.reportStatus?.(`Saved Search Set "${name.trim() || defaultName}" (${currentMatches.length} matches)`);
    } catch (err) {
      api.reportStatus?.(err?.message || 'Failed to save Search Set');
    }
  });

  btnReset.addEventListener('click', () => {
    query = '';
    lastResetNotice = '';
    cascadingRows = DEFAULT_FIND_TAGS_ROWS.map((r) => ({ ...r, field: { ...r.field } }));
    includeHidden.checked = false;
    searchInput.value = '';
    render();
    searchInput.focus();
  });

  // Auto-recompute on live edits, clears, indexing, and visibility changes without altering selection
  ctx.engine?.modelIndex?.onChange?.(() => {
    if (isOpen && viewMode !== 'family') render();
  });
  ctx.engine?.visibility?.onStateChange?.(() => {
    if (isOpen && viewMode !== 'family' && !includeHidden.checked) render();
  });
  btnClose.addEventListener('click', () => {
    finderApi.close();
  });

  btnSelectAll.addEventListener('click', async () => {
    const map = buildModelIdMapFromItems(currentMatches);
    if (Object.keys(map).length === 0) return;
    await applyNextSelectionMap(map);
    render();
  });

  btnClearSel.addEventListener('click', async () => {
    await applyNextSelectionMap({});
    render();
  });

  btnIsolate.addEventListener('click', async () => {
    const map = buildModelIdMapFromItems(currentMatches);
    if (Object.keys(map).length === 0) return;
    await ctx.engine?.isolation?.isolate?.(map, { mode: 'ghost' });
  });

  btnHide.addEventListener('click', async () => {
    const map = buildModelIdMapFromItems(currentMatches);
    if (Object.keys(map).length === 0) return;
    await ctx.engine?.visibility?.hideSelection?.(map);
  });

  btnFocus.addEventListener('click', async () => {
    const map = buildModelIdMapFromItems(currentMatches);
    if (Object.keys(map).length === 0) return;
    if (typeof ctx.engine?.focusOnSelection === 'function') {
      await ctx.engine.focusOnSelection(map);
    } else if (currentMatches[0]) {
      const entry = api.findLoadedModelEntry?.(currentMatches[0].modelId);
      if (entry?.model) await api.zoomToElementInModel?.(entry.model, Number(currentMatches[0].localId));
    }
  });

  function attachToHost(sidebarHost) {
    if (!sidebarHost || typeof sidebarHost.registerPane !== 'function') return;
    hostRef = sidebarHost;
    hostPane = sidebarHost.registerPane('tags', {
      title: 'Find Tags',
      countText: '',
      onShow: () => {
        isOpen = true;
        render();
        if (savedScrollTop > 0) listEl.scrollTop = savedScrollTop;
        api.refreshRibbon?.();
      },
      onHide: () => {
        savedScrollTop = listEl.scrollTop || 0;
        columnSizer.cancel();
        cleanupRowDrags();
        if (isOpen) {
          isOpen = false;
          panel.style.display = 'none';
          api.refreshRibbon?.();
        }
      },
    });
    panel.style.cssText =
      'display:flex;flex-direction:column;gap:5px;width:100%;height:100%;min-height:0;' +
      'background:var(--rs-bg);color:var(--rs-text);padding:6px 8px;border:none;border-radius:0;' +
      'box-shadow:none;backdrop-filter:none;font:12px/1.35 "Segoe UI",system-ui,sans-serif;overflow:hidden;';
    titleWrap.style.display = 'none';
    btnClose.style.display = 'none';
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:4px;flex-shrink:0;';
    modeSeg.style.cssText =
      'display:inline-flex;background:var(--rs-chrome);border:1px solid var(--rs-border);border-radius:0;padding:1px;gap:1px;';
    btnModeTree.style.borderRadius = btnModeSearch.style.borderRadius = btnFamily.style.borderRadius = '0';
    btnGroupPlano.style.borderRadius = btnGroupSystem.style.borderRadius = btnGroupSubTipo.style.borderRadius = '0';
    groupLabel.style.color = 'var(--rs-muted)';
    searchInput.className = 'rc-rs-input';
    searchInput.style.cssText = 'flex:1;';
    btnReset.className = 'rc-rs-btn';
    btnReset.style.cssText = '';
    btnAddFilterRow.className = 'rc-rs-btn';
    btnAddFilterRow.style.cssText = 'flex:1;';
    btnSaveFilterSet.className = 'rc-rs-btn';
    btnSaveFilterSet.style.cssText = 'flex:1;';
    for (const b of [btnSelectAll, btnClearSel, btnIsolate, btnHide, btnFocus]) {
      b.className = 'rc-rs-btn';
      b.style.cssText = 'flex:1;height:23px;padding:0 6px;font-size:11px;';
    }
    btnSelectAll.dataset.primaryAction = 'true';
    btnSelectAll.style.cssText =
      'flex:1;height:23px;padding:0 6px;font-size:11px;font-weight:600;' +
      'background:#0284c7;color:#ffffff;border:1px solid #0284c7;';
    listHeader.className = 'rc-rs-tag-search-header';
    listHeader.style.cssText = '';
    listEl.className = 'rc-rs-scroll';
    listEl.style.cssText = 'flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:1px;padding:0;';
    footerHint.style.cssText = 'font-size:10.5px;color:var(--rs-muted);text-align:center;padding-top:2px;flex-shrink:0;';
    hostPane.paneEl.appendChild(panel);
  }

  if (rightSidebarHost) attachToHost(rightSidebarHost);

  const finderApi = {
    attachToHost,
    open(mode = null) {
      if (mode === 'tree' || mode === 'search') viewMode = mode;
      isOpen = true;
      if (hostRef) {
        hostRef.activate('tags');
      } else {
        api.navisworks?.closeTree?.();
        render();
        api.refreshRibbon?.();
      }
      if (viewMode === 'family') return;
      searchInput.focus();
      searchInput.select();
    },
    close() {
      isOpen = false;
      columnSizer.cancel();
      cleanupRowDrags();
      if (hostRef) {
        if (hostRef.getActiveId() === 'tags') hostRef.close();
      } else {
        render();
        api.refreshRibbon?.();
      }
    },
    relayoutColumns() {
      // Narrowing/widening the outer panel must never squeeze Auto columns or rescan rows.
      // Columns retain their exact content/manual pixel widths inside the horizontal scroll surface.
    },
    toggleSearch() {
      if (isOpen && viewMode === 'search') this.close();
      else this.open('search');
    },
    toggle() {
      if (isOpen) this.close();
      else this.open();
    },
    isOpen: () => isOpen,
    refresh: () => {
      if (isOpen) render();
    },
  };

  api.tagFinder = finderApi;
  return finderApi;
}
