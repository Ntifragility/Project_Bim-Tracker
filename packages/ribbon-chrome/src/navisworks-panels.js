// packages/ribbon-chrome/src/navisworks-panels.js
// Pure-DOM Autodesk Navisworks-parity Selection Tree (right-docked / floating, opposite
// #sidebar.rc-dock-left), Find Items 2-pane rule builder, and Select Same popover menu.
// Zero Three.js / That Open engine imports (strict boundary compliance).
import { createCustomTreeControls } from "./custom-tree-controls.js";
import { RS_SVG_ICONS } from "./right-sidebar-host.js";

function resolveSvgIconForKind(kind) {
  if (kind === "model") return RS_SVG_ICONS.file;
  if (kind === "instance") return RS_SVG_ICONS.object;
  if (kind === "selection-set") return RS_SVG_ICONS.set;
  if (kind === "search-set") return RS_SVG_ICONS.search;
  return RS_SVG_ICONS.group;
}

const NODE_ICONS = {
  model: "📁",
  storey: "🏢",
  category: "📂",
  family: "🧩",
  type: "📐",
  instance: "🔹",
  "property-category": "🗂",
  "property-name": "🏷",
  "property-value": "📐",
  "search-set": "🔎",
  "selection-set": "📌",
};

const CONDITIONS = [
  { value: "=", label: "=" },
  { value: "!=", label: "≠" },
  { value: ">", label: ">" },
  { value: ">=", label: "≥" },
  { value: "<", label: "<" },
  { value: "<=", label: "≤" },
  { value: "contains", label: "Contains" },
  { value: "defined", label: "Defined" },
  { value: "undefined", label: "Undefined" },
];

const MAX_VISIBLE_LEAVES_DEFAULT = 250;

function stopOverlayEvents(el) {
  for (const ev of ["pointerdown", "pointerup", "click", "dblclick", "wheel", "contextmenu"]) {
    el.addEventListener(ev, (e) => e.stopPropagation());
  }
}

function appendAll(parent, ...nodes) {
  for (const n of nodes) {
    if (n) parent.appendChild(n);
  }
}

function resolveRibbonBottomPx(doc) {
  const ribbon = doc.getElementById("ribbon");
  if (ribbon && typeof ribbon.getBoundingClientRect === "function") {
    const rect = ribbon.getBoundingClientRect();
    if (rect && rect.bottom > 20) return Math.ceil(rect.bottom);
    if (ribbon.getAttribute("data-rc-collapsed") === "true") return 52;
  }
  return 148;
}

/**
 * Mounts the shared Navisworks Selection Tree, Find Items dialog, and Select Same menu.
 *
 * @param {object} opts
 * @param {HTMLElement} [opts.host] Parent container (defaults to document.body)
 * @param {object} opts.inspector Adapter backed by `engine.modelIndex`
 * @param {(keys: string[], meta?: { additive?: boolean, toggle?: boolean, focus?: boolean }) => void | Promise<void>} opts.onSelectKeys
 * @param {() => string[]} [opts.getSelectedKeys]
 * @param {(keys: string[], action: 'isolate'|'ghost'|'hide'|'focus') => void | Promise<void>} [opts.onViewportAction]
 * @param {() => void} [opts.onOpenStateChange]
 */
export function createNavisworksWorkspace({
  host = null,
  inspector,
  onSelectKeys,
  getSelectedKeys = () => [],
  onViewportAction = null,
  onOpenStateChange = null,
  customTree = null,
  rightSidebarHost = null,
} = {}) {
  const doc = host?.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!doc || !inspector) {
    return {
      isTreeOpen: () => false,
      isFindOpen: () => false,
      openTree() {},
      closeTree() {},
      toggleTree() {},
      toggleBrowse() {},
      toggleSets() {},
      isSetsOpen: () => false,
      openFind() {},
      closeFind() {},
      toggleFind() {},
      openSelectSameMenu() {},
      closeSelectSameMenu() {},
      syncSelection() {},
      refresh() {},
      destroy() {},
    };
  }

  const mountRoot = host || doc.body;

  // ── Shared UI State ──
  let treeOpen = false;
  let treeDockedRight = true; // Default docked on RIGHT edge (opposite left Properties sidebar)
  let treeWidthPx = 330;
  let treeMode = "standard"; // 'standard' | 'compact' | 'properties' | 'sets'
  let treeFilter = "";
  const expandedTreeIds = new Set();
  const showAllLeavesForNode = new Set();
  let selectedKeySet = new Set();

  let findOpen = false;
  let findScopeMode = "standard";
  const expandedScopeIds = new Set();
  const checkedScopeNodeIds = new Set();
  const scopeNodeKeysLookup = new Map(); // nodeId -> string[]
  let findRules = [
    { op: "AND", category: "Identity", property: "Family", condition: "=", value: "" },
    { op: "AND", category: "Dimensions", property: "Width", condition: "=", value: "" },
  ];
  let findToleranceMm = 1.0;
  let findMatchCase = false;
  let lastFindMatches = [];
  let findCycleIndex = -1;

  const hostedTree = Boolean(rightSidebarHost && typeof rightSidebarHost.registerPane === "function");
  let treePaneHandle = null;
  let treeScrollTopSaved = 0;

  // ─────────────────────────────────────────────────────────────
  // 1. RIGHT-SIDE SELECTION TREE PANEL
  // ─────────────────────────────────────────────────────────────
  const treePanel = doc.createElement("aside");
  treePanel.id = "nw-selection-tree-panel";
  treePanel.setAttribute("aria-label", "Navisworks Selection Tree");
  if (!hostedTree) stopOverlayEvents(treePanel);

  function applyTreePanelGeometry() {
    if (hostedTree) {
      treePanel.style.cssText =
        "display:flex;flex-direction:column;width:100%;height:100%;min-height:0;" +
        "background:var(--rs-bg);color:var(--rs-text);";
      return;
    }
    const topPx = resolveRibbonBottomPx(doc);
    if (treeDockedRight) {
      treePanel.style.cssText =
        `position:fixed;top:${topPx}px;right:0;bottom:0;width:${treeWidthPx}px;z-index:116;` +
        `display:${treeOpen ? "flex" : "none"};flex-direction:column;` +
        "background:rgba(15,23,42,0.97);color:#e2e8f0;border-left:1px solid #334155;" +
        "font:12px/1.35 system-ui,-apple-system,sans-serif;box-shadow:-10px 0 28px rgba(0,0,0,0.45);";
    } else {
      treePanel.style.cssText =
        `position:fixed;top:${topPx + 10}px;right:14px;width:${treeWidthPx}px;` +
        `height:min(580px, calc(100vh - ${topPx + 28}px));z-index:119;` +
        `display:${treeOpen ? "flex" : "none"};flex-direction:column;border-radius:8px;` +
        "background:rgba(15,23,42,0.97);color:#e2e8f0;border:1px solid #334155;" +
        "font:12px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 16px 40px rgba(0,0,0,0.58);";
    }
  }

  // Left-edge horizontal resize grip
  const treeResizeGrip = doc.createElement("div");
  treeResizeGrip.title = "Drag to resize Selection Tree";
  treeResizeGrip.style.cssText =
    "position:absolute;top:0;left:0;bottom:0;width:5px;cursor:ew-resize;z-index:2;";
  treePanel.appendChild(treeResizeGrip);

  let resizingTree = false;
  let resizeStartX = 0;
  let resizeStartW = 330;
  treeResizeGrip.addEventListener("pointerdown", (e) => {
    resizingTree = true;
    resizeStartX = e.clientX;
    resizeStartW = treeWidthPx;
    e.preventDefault();
  });

  // Header
  const treeHeader = doc.createElement("div");
  treeHeader.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:6px;" +
    "padding:8px 10px;border-bottom:1px solid #334155;background:#0f172a;flex-shrink:0;";

  const treeTitleWrap = doc.createElement("div");
  treeTitleWrap.style.cssText = "display:flex;align-items:center;gap:6px;min-width:0;";
  const treeTitle = doc.createElement("strong");
  treeTitle.textContent = "🌳 Selection Tree";
  treeTitle.style.cssText = "font-size:12px;color:#f8fafc;white-space:nowrap;";
  const treeCountBadge = doc.createElement("span");
  treeCountBadge.style.cssText =
    "font-size:10px;padding:1px 6px;border-radius:10px;background:#1e293b;color:#38bdf8;" +
    "border:1px solid #334155;font-family:monospace;white-space:nowrap;";
  appendAll(treeTitleWrap, treeTitle, treeCountBadge);

  const treeControlsWrap = doc.createElement("div");
  treeControlsWrap.style.cssText = "display:flex;align-items:center;gap:4px;";

  const modeSelect = doc.createElement("select");
  modeSelect.id = "nw-tree-mode-select";
  modeSelect.title = "Navisworks Selection Tree Mode";
  modeSelect.style.cssText =
    "background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:4px;" +
    "padding:2px 6px;font-size:11px;font-weight:600;cursor:pointer;";
  const customTreeEnabled = Boolean(
    customTree?.enabled && typeof inspector.getCustomTree === "function",
  );
  const customExpandedTreeIds = new Set();
  let lastCustomResult = null;
  let lastRenderedCustomRev = -1;
  let customSearchDebounce = null;
  let pendingChangeFlush = false;

  const modeOptions = [
    ["standard", "Standard"],
    ["compact", "Compact"],
    ["properties", "Properties"],
    ["sets", "Sets"],
  ];
  if (customTreeEnabled) modeOptions.push(["custom", "Custom"]);
  for (const [val, label] of modeOptions) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = label;
    modeSelect.appendChild(opt);
  }

  const btnPinDock = doc.createElement("button");
  btnPinDock.type = "button";
  btnPinDock.textContent = "📌";
  btnPinDock.title = "Toggle Right-Docked vs Floating Window";
  btnPinDock.style.cssText =
    "background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:4px;" +
    "font-size:11px;cursor:pointer;padding:2px 5px;";

  const btnTreeClose = doc.createElement("button");
  btnTreeClose.type = "button";
  btnTreeClose.textContent = "✕";
  btnTreeClose.title = "Close Selection Tree";
  btnTreeClose.style.cssText =
    "background:transparent;color:#94a3b8;border:none;font-size:13px;cursor:pointer;padding:2px 5px;";

  appendAll(treeControlsWrap, modeSelect, btnPinDock, btnTreeClose);
  appendAll(treeHeader, treeTitleWrap, treeControlsWrap);

  // Quick Filter & Tree Toolbar
  const treeFilterRow = doc.createElement("div");
  treeFilterRow.style.cssText =
    "display:flex;align-items:center;gap:4px;padding:6px 10px;border-bottom:1px solid #1e293b;flex-shrink:0;";
  const treeFilterInput = doc.createElement("input");
  treeFilterInput.type = "text";
  treeFilterInput.placeholder = "Quick filter family, 200 mm, storey...";
  treeFilterInput.style.cssText =
    "flex:1;min-width:0;background:#1e293b;color:#f8fafc;border:1px solid #475569;" +
    "border-radius:4px;padding:4px 7px;font-size:11px;outline:none;";

  const mkSmallToolBtn = (label, title) => {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = title;
    b.style.cssText =
      "background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;" +
      "padding:3px 6px;font-size:10px;font-weight:600;cursor:pointer;white-space:nowrap;";
    return b;
  };
  const btnExpandTop = mkSmallToolBtn("▾", "Expand top levels");
  const btnCollapseAll = mkSmallToolBtn("▸", "Collapse all");
  const btnSaveSelSet = mkSmallToolBtn("+ Set", "Save current 3D selection as Selection Set");
  btnSaveSelSet.style.display = "none";
  appendAll(treeFilterRow, treeFilterInput, btnExpandTop, btnCollapseAll, btnSaveSelSet);

  // Tree Scroll Body
  const treeBody = doc.createElement("div");
  treeBody.id = "nw-selection-tree-body";
  treeBody.style.cssText = "flex:1;overflow:auto;padding:6px 8px;display:flex;flex-direction:column;gap:1px;";

  // Footer
  const treeFooter = doc.createElement("div");
  treeFooter.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:4px;" +
    "padding:7px 10px;border-top:1px solid #334155;background:#0f172a;flex-shrink:0;flex-wrap:wrap;";
  const treeSelSummary = doc.createElement("span");
  treeSelSummary.style.cssText = "font-size:11px;color:#94a3b8;font-family:monospace;";
  treeSelSummary.textContent = "0 selected";

  const treeActionWrap = doc.createElement("div");
  treeActionWrap.style.cssText = "display:flex;align-items:center;gap:4px;";
  const btnTreeFind = mkSmallToolBtn("🔍 Find", "Open Find Items");
  const btnTreeGhost = mkSmallToolBtn("Ghost", "Ghost Isolate selected elements");
  const btnTreeIsolate = mkSmallToolBtn("Isolate", "Hard Isolate selected elements");
  const btnTreeHide = mkSmallToolBtn("Hide", "Hide selected elements");
  const btnTreeFocus = mkSmallToolBtn("Zoom", "Focus camera on selected elements");
  appendAll(treeActionWrap, btnTreeFind, btnTreeGhost, btnTreeIsolate, btnTreeHide, btnTreeFocus);
  appendAll(treeFooter, treeSelSummary, treeActionWrap);

  function findNodeById(list, targetId) {
    for (const n of list || []) {
      if (n.id === targetId) return n;
      if (n.children?.length) {
        const hit = findNodeById(n.children, targetId);
        if (hit) return hit;
      }
    }
    return null;
  }

  function verifyCustomActionFresh(nodeId = null) {
    if (treeMode !== "custom" || !customControls) return { ok: true };
    if (customControls.isDebouncing()) {
      customControls.setStaleWarning("Results changed. Select again.");
      return { ok: false };
    }
    const fresh = inspector.getCustomTree(customControls.getQuery());
    if (fresh.indexing || fresh.issues.length > 0 || fresh.revision !== lastRenderedCustomRev) {
      customControls.setStaleWarning("Results changed. Select again.");
      renderSelectionTree();
      return { ok: false };
    }
    if (nodeId) {
      const node = findNodeById(fresh.nodes, nodeId);
      if (!node) {
        customControls.setStaleWarning("Results changed. Select again.");
        renderSelectionTree();
        return { ok: false };
      }
      return { ok: true, keys: node.elementKeys };
    }
    return { ok: true, keys: fresh.matchKeys };
  }

  const customControls = customTreeEnabled
    ? createCustomTreeControls({
        doc,
        inspector,
        customTreeConfig: customTree,
        getFilterText: () => treeFilter,
        onClearSearch: () => {
          treeFilter = "";
          treeFilterInput.value = "";
        },
        onQueryChange: () => {
          if (treeOpen && treeMode === "custom") renderSelectionTree();
        },
        onSelectMatches: () => {
          const check = verifyCustomActionFresh();
          if (!check.ok || !check.keys?.length) return;
          void emitSelectionFromKeys(check.keys);
        },
        onIsolateMatches: () => {
          const check = verifyCustomActionFresh();
          if (!check.ok || !check.keys?.length) return;
          void onViewportAction?.(check.keys, "isolate");
        },
      })
    : null;

  if (hostedTree) {
    treeResizeGrip.style.display = "none";
    treeHeader.style.display = "none";
    const hostedControls = doc.createElement("div");
    hostedControls.className = "rc-rs-controls";
    modeSelect.className = "rc-rs-select";
    modeSelect.style.cssText = "width:100%;";
    treeFilterRow.className = "rc-rs-row";
    treeFilterRow.style.cssText = "";
    treeFilterInput.className = "rc-rs-input";
    treeFilterInput.style.cssText = "flex:1;";
    for (const b of [btnExpandTop, btnCollapseAll, btnSaveSelSet]) {
      b.className = "rc-rs-btn";
      b.style.cssText = b === btnSaveSelSet ? "display:none;" : "min-width:24px;padding:0 6px;";
    }
    btnExpandTop.textContent = "+";
    btnCollapseAll.textContent = "−";
    appendAll(hostedControls, modeSelect, treeFilterRow);
    treeBody.className = "rc-rs-scroll";
    treeBody.style.cssText = "";
    treeBody.setAttribute("role", "tree");
    treeFooter.className = "rc-rs-footer";
    treeFooter.style.cssText = "";
    treeSelSummary.style.cssText = "font-size:11px;color:var(--rs-muted);font-variant-numeric:tabular-nums;";
    for (const b of [btnTreeFind, btnTreeGhost, btnTreeIsolate, btnTreeHide, btnTreeFocus]) {
      b.className = "rc-rs-btn";
      b.style.cssText = "height:22px;padding:0 6px;font-size:11px;";
    }
    btnTreeFind.textContent = "Find";

    treePaneHandle = rightSidebarHost.registerPane("tree", {
      title: "Selection Tree",
      countText: "",
      onShow: () => {
        treeOpen = true;
        renderSelectionTree();
        if (treeScrollTopSaved > 0) treeBody.scrollTop = treeScrollTopSaved;
      },
      onHide: () => {
        treeScrollTopSaved = treeBody.scrollTop || 0;
        if (treeOpen) {
          treeOpen = false;
          onOpenStateChange?.();
        }
      },
    });
    appendAll(treePanel, hostedControls, customControls?.el, treeBody, treeFooter);
    treePaneHandle.paneEl.appendChild(treePanel);
  } else {
    appendAll(treePanel, treeHeader, treeFilterRow, customControls?.el, treeBody, treeFooter);
    mountRoot.appendChild(treePanel);
  }

  // ─────────────────────────────────────────────────────────────
  // 2. FLOATING NODE CONTEXT MENU & SELECT SAME POPOVER
  // ─────────────────────────────────────────────────────────────
  const popupMenu = doc.createElement("div");
  popupMenu.id = "nw-popup-menu";
  popupMenu.style.cssText =
    "position:fixed;z-index:140;display:none;flex-direction:column;min-width:230px;max-width:340px;" +
    "background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:6px;padding:4px;" +
    "box-shadow:0 12px 32px rgba(0,0,0,0.65);font:12px/1.35 system-ui,-apple-system,sans-serif;";
  stopOverlayEvents(popupMenu);
  mountRoot.appendChild(popupMenu);

  function closePopupMenu() {
    popupMenu.style.display = "none";
    popupMenu.innerHTML = "";
  }

  function showPopupMenuAt(x, y, items = []) {
    popupMenu.innerHTML = "";
    for (const item of items) {
      if (item.divider) {
        const hr = doc.createElement("div");
        hr.style.cssText = "height:1px;background:#334155;margin:4px 2px;";
        popupMenu.appendChild(hr);
        continue;
      }
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.disabled = Boolean(item.disabled);
      btn.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;" +
        "text-align:left;background:transparent;border:none;border-radius:4px;padding:6px 8px;" +
        `color:${item.disabled ? "#64748b" : item.danger ? "#f87171" : "#e2e8f0"};` +
        `cursor:${item.disabled ? "default" : "pointer"};font-size:11.5px;`;
      const left = doc.createElement("span");
      left.textContent = item.label;
      left.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      btn.appendChild(left);

      if (item.badge !== undefined && item.badge !== null) {
        const badge = doc.createElement("span");
        badge.textContent = String(item.badge);
        badge.style.cssText =
          "font-size:10px;padding:1px 6px;border-radius:8px;background:#1e293b;color:#38bdf8;" +
          "border:1px solid #334155;font-family:monospace;flex-shrink:0;";
        btn.appendChild(badge);
      }

      if (!item.disabled && typeof item.onClick === "function") {
        btn.addEventListener("mouseenter", () => {
          btn.style.background = "#1e293b";
        });
        btn.addEventListener("mouseleave", () => {
          btn.style.background = "transparent";
        });
        btn.addEventListener("click", () => {
          closePopupMenu();
          item.onClick();
        });
      }
      popupMenu.appendChild(btn);
    }

    popupMenu.style.display = "flex";
    const vw = doc.defaultView?.innerWidth || 1280;
    const vh = doc.defaultView?.innerHeight || 800;
    const rect = popupMenu.getBoundingClientRect?.() || { width: 260, height: 220 };
    popupMenu.style.left = `${Math.max(8, Math.min(x, vw - (rect.width || 260) - 8))}px`;
    popupMenu.style.top = `${Math.max(8, Math.min(y, vh - (rect.height || 220) - 8))}px`;
  }

  // ─────────────────────────────────────────────────────────────
  // 3. NAVISWORKS 2-PANE `FIND ITEMS` DIALOG
  // ─────────────────────────────────────────────────────────────
  const findDialog = doc.createElement("section");
  findDialog.id = "nw-find-items-dialog";
  findDialog.setAttribute("aria-label", "Navisworks Find Items");
  findDialog.style.cssText =
    "position:fixed;top:172px;left:max(336px, calc(50vw - 345px));width:min(690px, calc(100vw - 28px));" +
    "height:min(450px, calc(100vh - 196px));z-index:125;display:none;flex-direction:column;" +
    "background:rgba(15,23,42,0.98);color:#e2e8f0;border:1px solid #475569;border-radius:8px;" +
    "font:12px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,0.68);";
  stopOverlayEvents(findDialog);

  // Draggable Find Header
  const findHeader = doc.createElement("div");
  findHeader.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;" +
    "background:#0f172a;border-bottom:1px solid #334155;border-radius:8px 8px 0 0;cursor:move;flex-shrink:0;";
  const findTitle = doc.createElement("strong");
  findTitle.textContent = "🔍 Find Items (Navisworks Search)";
  findTitle.style.cssText = "font-size:12.5px;color:#f8fafc;";

  const findHeaderActions = doc.createElement("div");
  findHeaderActions.style.cssText = "display:flex;align-items:center;gap:6px;";
  const btnFillFromSelection = doc.createElement("button");
  btnFillFromSelection.type = "button";
  btnFillFromSelection.id = "nw-find-fill-from-selection";
  btnFillFromSelection.textContent = "⚡ Fill from 3D Selection";
  btnFillFromSelection.title = "Auto-fill Family and Width/Dimensions from currently selected 3D element";
  btnFillFromSelection.style.cssText =
    "background:#1e293b;color:#38bdf8;border:1px solid #0284c7;border-radius:4px;" +
    "padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;";

  const btnFindClose = doc.createElement("button");
  btnFindClose.type = "button";
  btnFindClose.textContent = "✕";
  btnFindClose.title = "Close Find Items";
  btnFindClose.style.cssText =
    "background:transparent;color:#94a3b8;border:none;font-size:13px;cursor:pointer;padding:2px 5px;";
  appendAll(findHeaderActions, btnFillFromSelection, btnFindClose);
  appendAll(findHeader, findTitle, findHeaderActions);

  let draggingFind = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  findHeader.addEventListener("pointerdown", (e) => {
    if (e.target.closest?.("button,select,input")) return;
    const rect = findDialog.getBoundingClientRect();
    draggingFind = true;
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    e.preventDefault();
  });

  // 2-Pane Split Body
  const findSplit = doc.createElement("div");
  findSplit.style.cssText = "flex:1;display:flex;min-height:0;overflow:hidden;";

  // Left Pane: Scope Tree ("Search in:")
  const scopePane = doc.createElement("div");
  scopePane.style.cssText =
    "width:235px;flex-shrink:0;border-right:1px solid #334155;display:flex;flex-direction:column;min-height:0;";
  const scopeHeader = doc.createElement("div");
  scopeHeader.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:4px;padding:6px 8px;" +
    "border-bottom:1px solid #1e293b;background:#0b1120;";
  const scopeLabel = doc.createElement("span");
  scopeLabel.textContent = "Search in:";
  scopeLabel.style.cssText = "font-size:11px;color:#94a3b8;font-weight:600;";

  const scopeModeSelect = doc.createElement("select");
  scopeModeSelect.style.cssText =
    "background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:2px 5px;font-size:10.5px;";
  for (const [val, label] of [
    ["standard", "Standard"],
    ["compact", "Compact"],
    ["properties", "Properties"],
  ]) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = label;
    scopeModeSelect.appendChild(opt);
  }
  const btnClearScope = mkSmallToolBtn("All", "Clear scope restriction (search all visible models)");
  appendAll(scopeHeader, scopeLabel, scopeModeSelect, btnClearScope);

  const scopeHint = doc.createElement("div");
  scopeHint.style.cssText = "padding:4px 8px;font-size:10px;color:#38bdf8;background:#0f172a;border-bottom:1px solid #1e293b;";
  const scopeTreeBody = doc.createElement("div");
  scopeTreeBody.style.cssText = "flex:1;overflow:auto;padding:5px 6px;display:flex;flex-direction:column;gap:1px;";
  appendAll(scopePane, scopeHeader, scopeHint, scopeTreeBody);

  // Right Pane: Condition Table + Options
  const rulesPane = doc.createElement("div");
  rulesPane.style.cssText = "flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;";

  const rulesHeaderStrip = doc.createElement("div");
  rulesHeaderStrip.style.cssText =
    "display:grid;grid-template-columns:52px 1.1fr 1.1fr 78px 1.25fr 24px;gap:5px;" +
    "padding:6px 10px;background:#0b1120;border-bottom:1px solid #1e293b;" +
    "font-size:10px;font-weight:700;color:#94a3b8;text-transform:uppercase;";
  for (const col of ["Op", "Category", "Property", "Cond", "Value", ""]) {
    const sp = doc.createElement("span");
    sp.textContent = col;
    rulesHeaderStrip.appendChild(sp);
  }

  const rulesListWrap = doc.createElement("div");
  rulesListWrap.id = "nw-find-rules-list";
  rulesListWrap.style.cssText = "flex:1;overflow:auto;padding:8px 10px;display:flex;flex-direction:column;gap:6px;";

  const datalistContainer = doc.createElement("div");
  datalistContainer.style.display = "none";

  // Rule Toolbar + Options Strip
  const rulesOptionsBar = doc.createElement("div");
  rulesOptionsBar.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;" +
    "padding:6px 10px;border-top:1px solid #1e293b;background:#0b1120;";

  const ruleAddBtns = doc.createElement("div");
  ruleAddBtns.style.cssText = "display:flex;align-items:center;gap:5px;";
  const btnAddRule = mkSmallToolBtn("+ Add Condition", "Append another property/dimension rule");
  const btnPresetFamWidth = mkSmallToolBtn("Preset: Family + Width", "Reset rules to Family = ... AND Width = ...");
  const btnClearRules = mkSmallToolBtn("Reset", "Clear all rules");
  appendAll(ruleAddBtns, btnAddRule, btnPresetFamWidth, btnClearRules);

  const tolWrap = doc.createElement("div");
  tolWrap.style.cssText = "display:flex;align-items:center;gap:8px;font-size:11px;color:#cbd5e1;";

  const matchCaseLabel = doc.createElement("label");
  matchCaseLabel.style.cssText = "display:inline-flex;align-items:center;gap:4px;cursor:pointer;";
  const chkMatchCase = doc.createElement("input");
  chkMatchCase.type = "checkbox";
  const matchCaseTxt = doc.createElement("span");
  matchCaseTxt.textContent = "Match case";
  appendAll(matchCaseLabel, chkMatchCase, matchCaseTxt);

  const tolLabel = doc.createElement("label");
  tolLabel.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
  const tolTxt = doc.createElement("span");
  tolTxt.textContent = "± mm:";
  tolLabel.appendChild(tolTxt);
  const tolInput = doc.createElement("input");
  tolInput.type = "number";
  tolInput.min = "0";
  tolInput.step = "0.5";
  tolInput.value = "1.0";
  tolInput.style.cssText =
    "width:52px;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:2px 5px;font-size:11px;";
  tolLabel.appendChild(tolInput);

  appendAll(tolWrap, matchCaseLabel, tolLabel);
  appendAll(rulesOptionsBar, ruleAddBtns, tolWrap);
  appendAll(rulesPane, rulesHeaderStrip, rulesListWrap, datalistContainer, rulesOptionsBar);
  appendAll(findSplit, scopePane, rulesPane);

  // Find Footer
  const findFooter = doc.createElement("div");
  findFooter.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;" +
    "border-top:1px solid #334155;background:#0f172a;border-radius:0 0 8px 8px;flex-shrink:0;flex-wrap:wrap;";
  const findStatusText = doc.createElement("span");
  findStatusText.id = "nw-find-status";
  findStatusText.style.cssText = "font-size:11px;color:#38bdf8;font-family:monospace;";
  findStatusText.textContent = "Set Family / Dimension conditions and click Find All";

  const findBtnsWrap = doc.createElement("div");
  findBtnsWrap.style.cssText = "display:flex;align-items:center;gap:6px;";
  const mkFindBtn = (id, label, primary = false) => {
    const b = doc.createElement("button");
    b.type = "button";
    b.id = id;
    b.textContent = label;
    b.style.cssText = primary
      ? "background:#0284c7;color:#f8fafc;border:none;border-radius:5px;padding:5px 12px;font-size:11.5px;font-weight:700;cursor:pointer;"
      : "background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:5px;padding:5px 9px;font-size:11px;font-weight:600;cursor:pointer;";
    return b;
  };
  const btnFindFirst = mkFindBtn("nw-btn-find-first", "Find First");
  const btnFindNext = mkFindBtn("nw-btn-find-next", "Find Next");
  const btnFindAll = mkFindBtn("nw-btn-find-all", "Find All", true);
  const btnSaveSearchSet = mkFindBtn("nw-btn-save-search-set", "💾 Save Search Set");
  appendAll(findBtnsWrap, btnFindFirst, btnFindNext, btnFindAll, btnSaveSearchSet);
  appendAll(findFooter, findStatusText, findBtnsWrap);

  appendAll(findDialog, findHeader, findSplit, findFooter);
  mountRoot.appendChild(findDialog);

  // Global drag / outside-click handlers
  const onDocPointerMove = (e) => {
    if (resizingTree) {
      const vw = doc.defaultView?.innerWidth || 1280;
      const rightEdge = treeDockedRight ? vw : vw - 14;
      treeWidthPx = Math.max(260, Math.min(560, rightEdge - e.clientX));
      applyTreePanelGeometry();
    } else if (draggingFind) {
      const vw = doc.defaultView?.innerWidth || 1280;
      const vh = doc.defaultView?.innerHeight || 800;
      const left = Math.max(8, Math.min(vw - 220, e.clientX - dragOffsetX));
      const top = Math.max(8, Math.min(vh - 100, e.clientY - dragOffsetY));
      findDialog.style.left = `${left}px`;
      findDialog.style.top = `${top}px`;
    }
  };
  const onDocPointerUp = () => {
    resizingTree = false;
    draggingFind = false;
  };
  const onDocPointerDownCapture = (e) => {
    if (popupMenu.style.display !== "none" && !popupMenu.contains(e.target)) {
      closePopupMenu();
    }
  };

  const eventRoot = typeof doc.addEventListener === "function" ? doc : doc.body;
  eventRoot?.addEventListener?.("pointermove", onDocPointerMove);
  eventRoot?.addEventListener?.("pointerup", onDocPointerUp);
  eventRoot?.addEventListener?.("pointerdown", onDocPointerDownCapture, true);

  // ─────────────────────────────────────────────────────────────
  // RENDERING & INTERACTION LOGIC
  // ─────────────────────────────────────────────────────────────
  function computeNodeSelectionState(elementKeys = []) {
    if (!elementKeys.length || selectedKeySet.size === 0) return "none";
    let hit = 0;
    for (const k of elementKeys) {
      if (selectedKeySet.has(k)) hit++;
    }
    if (hit === 0) return "none";
    if (hit === elementKeys.length) return "all";
    return "partial";
  }

  function activeExpandedSet() {
    return treeMode === "custom" ? customExpandedTreeIds : expandedTreeIds;
  }

  function getCurrentTreeResult() {
    if (treeMode === "custom" && customControls) {
      const res = inspector.getCustomTree(customControls.getQuery());
      lastCustomResult = res;
      return res;
    }
    let nodes = inspector.getTree?.(treeMode, { filterText: treeFilter }) || [];
    if (treeMode === "sets" && treeFilter.trim()) {
      const term = treeFilter.trim().toLowerCase();
      nodes = nodes.filter(node => node.label.toLowerCase().includes(term));
    }
    return { revision: 0, nodes, matchKeys: [], issues: [], indexing: false };
  }

  function autoSeedInitialExpansion(nodes) {
    const exp = activeExpandedSet();
    if (exp.size > 0) return;
    for (const n of nodes) {
      exp.add(n.id);
      if (treeMode === "properties" && n.label === "Dimensions") {
        for (const child of n.children || []) exp.add(child.id);
      } else if ((n.children || []).length <= 4) {
        for (const child of n.children || []) exp.add(child.id);
      }
    }
  }

  function renderSelectionTree() {
    if (!treeOpen) return;
    applyTreePanelGeometry();

    const status = inspector.getStatus?.() || { indexing: false, indexedCount: 0 };
    const statusText = status.indexing
      ? `Indexing ${status.indexedCount}…`
      : `${status.indexedCount} items`;
    treeCountBadge.textContent = statusText;
    if (hostedTree && treePaneHandle) {
      treePaneHandle.setTitle(treeMode === "sets" ? "Sets" : "Selection Tree", treeMode === "sets" ? "" : `(${status.indexedCount})`);
    }
    btnSaveSelSet.style.display = treeMode === "sets" ? "inline-flex" : "none";
    treeSelSummary.textContent = `${selectedKeySet.size} selected`;

    const isCustom = treeMode === "custom" && Boolean(customControls);
    customControls?.setVisible(isCustom);
    btnExpandTop.hidden = btnCollapseAll.hidden = treeMode === "sets";
    treeFilterInput.placeholder = treeMode === "sets" ? "Filter saved sets by name…" : isCustom
      ? "Search within matches…"
      : "Quick filter family, 200 mm, storey...";

    const result = getCurrentTreeResult();
    const nodes = result.nodes || [];
    if (isCustom) {
      lastRenderedCustomRev = result.revision;
      const matchSet = new Set(result.matchKeys || []);
      let selectedMatches = 0;
      for (const k of selectedKeySet) {
        if (matchSet.has(k)) selectedMatches++;
      }
      customControls.updateResultUi(result, selectedMatches);
    }
    autoSeedInitialExpansion(nodes);

    treeBody.innerHTML = "";
    if (nodes.length === 0) {
      const empty = doc.createElement("div");
      empty.style.cssText = "padding:18px 10px;text-align:center;color:#64748b;font-size:11.5px;";
      empty.textContent =
        isCustom && result.issues?.length > 0
          ? "Fix or remove invalid filters above to view matches."
          : isCustom
            ? "0 matches for the current filters."
            : treeMode === "sets"
              ? treeFilter.trim() ? "No saved sets match this name." : "No saved Search Sets or Selection Sets yet. Save one from Find Items or '+ Set'."
              : status.indexedCount === 0
                ? "Load an IFC or .frag model to browse its Selection Tree."
                : "No elements match the quick filter.";
      treeBody.appendChild(empty);
      return;
    }

    const expSet = activeExpandedSet();
    const forceExpand = !isCustom && treeFilter.trim().length > 0;
    const renderNodes = (list, depth) => {
      const cap =
        (depth >= 4 || (isCustom && list[0]?.kind === "instance")) &&
        !showAllLeavesForNode.has(list[0]?.id?.split("/").slice(0, -1).join("/"))
          ? MAX_VISIBLE_LEAVES_DEFAULT
          : list.length;
      const slice = list.slice(0, cap);

      for (const node of slice) {
        const hasChildren = Array.isArray(node.children) && node.children.length > 0;
        const expanded = forceExpand || expSet.has(node.id);
        const selState = computeNodeSelectionState(node.elementKeys);

        const row = doc.createElement("div");
        row.setAttribute("data-tree-node-id", node.id);
        row.setAttribute("role", "treeitem");
        row.setAttribute("tabindex", "0");
        if (hasChildren) row.setAttribute("aria-expanded", expanded ? "true" : "false");

        if (hostedTree) {
          row.className = "rc-rs-tree-row";
          row.style.setProperty("--rs-depth", String(depth));
          row.setAttribute("data-selected", selState);
          if (node.kind === "model") row.setAttribute("data-root", "true");

          for (let g = 0; g < depth; g++) {
            const guide = doc.createElement("span");
            guide.className = "rc-rs-guide";
            guide.style.left = `${13 + g * 16}px`;
            row.appendChild(guide);
          }

          if (hasChildren) {
            const disc = doc.createElement("button");
            disc.type = "button";
            disc.className = "rc-rs-disclosure";
            disc.setAttribute("aria-label", expanded ? `Collapse ${node.label}` : `Expand ${node.label}`);
            const box = doc.createElement("span");
            box.className = "rc-rs-disclosure-box";
            box.textContent = expanded ? "−" : "+";
            disc.appendChild(box);
            disc.addEventListener("click", (e) => {
              e.stopPropagation();
              if (expSet.has(node.id)) expSet.delete(node.id);
              else expSet.add(node.id);
              renderSelectionTree();
            });
            row.appendChild(disc);
          } else {
            const leafGap = doc.createElement("span");
            leafGap.className = "rc-rs-disclosure-leaf";
            row.appendChild(leafGap);
          }

          const icon = doc.createElement("span");
          icon.className = "rc-rs-icon";
          icon.innerHTML = resolveSvgIconForKind(node.kind);

          const lbl = doc.createElement("span");
          lbl.className = "rc-rs-label";
          lbl.textContent = node.label;
          lbl.title = `${node.label} (${node.count} elements)`;

          appendAll(row, icon, lbl);

          if (node.kind !== "instance") {
            const pill = doc.createElement("span");
            pill.className = "rc-rs-row-count";
            pill.textContent = String(node.count);
            row.appendChild(pill);
          }
        } else {
          row.style.cssText =
            `display:flex;align-items:center;gap:5px;padding:3px 6px 3px ${6 + depth * 13}px;` +
            "border-radius:4px;cursor:pointer;user-select:none;" +
            (selState === "all"
              ? "background:#0369a1;color:#f8fafc;"
              : selState === "partial"
                ? "background:rgba(2,132,199,0.22);border-left:2px solid #38bdf8;"
                : "background:transparent;");

          const caret = doc.createElement("span");
          caret.textContent = hasChildren ? (expanded ? "▾" : "▸") : " ";
          caret.style.cssText = "width:12px;text-align:center;color:#94a3b8;font-size:10px;flex-shrink:0;";
          if (hasChildren) {
            caret.addEventListener("click", (e) => {
              e.stopPropagation();
              if (expSet.has(node.id)) expSet.delete(node.id);
              else expSet.add(node.id);
              renderSelectionTree();
            });
          }

          const icon = doc.createElement("span");
          icon.textContent = NODE_ICONS[node.kind] || "•";
          icon.style.cssText = "font-size:11px;flex-shrink:0;";

          const lbl = doc.createElement("span");
          lbl.textContent = node.label;
          lbl.title = `${node.label} (${node.count} elements)`;
          lbl.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;";

          appendAll(row, caret, icon, lbl);

          if (node.kind !== "instance") {
            const pill = doc.createElement("span");
            pill.textContent = String(node.count);
            pill.style.cssText =
              "font-size:10px;padding:0 5px;border-radius:8px;font-family:monospace;flex-shrink:0;" +
              (selState === "all" ? "background:rgba(15,23,42,0.5);color:#e0f2fe;" : "background:#1e293b;color:#94a3b8;");
            row.appendChild(pill);
          }
        }

        row.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            row.click();
          } else if (e.key === "ArrowRight" && hasChildren && !expanded) {
            e.preventDefault();
            expSet.add(node.id);
            renderSelectionTree();
          } else if (e.key === "ArrowLeft" && hasChildren && expanded) {
            e.preventDefault();
            expSet.delete(node.id);
            renderSelectionTree();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const allRows = Array.from(treeBody.querySelectorAll?.("[data-tree-node-id]") || []);
            const idx = allRows.indexOf(row);
            const next = e.key === "ArrowDown" ? allRows[idx + 1] : allRows[idx - 1];
            next?.focus?.();
          }
        });

        row.addEventListener("click", (e) => {
          const toggle = e.ctrlKey || e.metaKey;
          const additive = e.shiftKey;
          if (isCustom) {
            const check = verifyCustomActionFresh(node.id);
            if (!check.ok) return;
            void emitSelectionFromKeys(check.keys, { toggle, additive });
          } else {
            void emitSelectionFromKeys(node.elementKeys, { toggle, additive });
          }
        });

        row.addEventListener("dblclick", () => {
          if (isCustom) {
            const check = verifyCustomActionFresh(node.id);
            if (!check.ok) return;
            void emitSelectionFromKeys(check.keys, { focus: true });
          } else {
            void emitSelectionFromKeys(node.elementKeys, { focus: true });
          }
        });

        row.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          openTreeNodeContextMenu(e.clientX, e.clientY, node);
        });

        treeBody.appendChild(row);

        if (hasChildren && expanded) {
          renderNodes(node.children, depth + 1);
        }
      }

      if (list.length > cap) {
        const parentPrefix = list[0]?.id?.split("/").slice(0, -1).join("/") || "root";
        const moreBtn = doc.createElement("button");
        moreBtn.type = "button";
        moreBtn.textContent = `Show all ${list.length} items…`;
        moreBtn.style.cssText =
          `margin:2px 6px 4px ${18 + depth * 13}px;background:#1e293b;color:#38bdf8;` +
          "border:1px solid #334155;border-radius:4px;padding:2px 8px;font-size:10.5px;cursor:pointer;align-self:flex-start;";
        moreBtn.addEventListener("click", () => {
          showAllLeavesForNode.add(parentPrefix);
          renderSelectionTree();
        });
        treeBody.appendChild(moreBtn);
      }
    };

    renderNodes(nodes, 0);
  }

  function openTreeNodeContextMenu(x, y, node) {
    const items = [
      {
        label: `Select in 3D (${node.count})`,
        onClick: () => void emitSelectionFromKeys(node.elementKeys),
      },
      {
        label: "🔍 Find Items in This Scope…",
        onClick: () => {
          checkedScopeNodeIds.clear();
          scopeNodeKeysLookup.set(node.id, node.elementKeys);
          checkedScopeNodeIds.add(node.id);
          if (node.kind === "family") {
            findRules = [
              { op: "AND", category: "Identity", property: "Family", condition: "=", value: node.label },
              { op: "AND", category: "Dimensions", property: "Width", condition: "=", value: "" },
            ];
          }
          openFind();
        },
      },
      { divider: true },
      {
        label: "◈ Ghost Isolate",
        onClick: async () => {
          await emitSelectionFromKeys(node.elementKeys);
          await onViewportAction?.(node.elementKeys, "ghost");
        },
      },
      {
        label: "◌ Hard Isolate",
        onClick: async () => {
          await emitSelectionFromKeys(node.elementKeys);
          await onViewportAction?.(node.elementKeys, "isolate");
        },
      },
      {
        label: "🙈 Hide",
        onClick: async () => {
          await onViewportAction?.(node.elementKeys, "hide");
        },
      },
      {
        label: "◎ Focus Camera",
        onClick: async () => {
          await emitSelectionFromKeys(node.elementKeys, { focus: true });
        },
      },
    ];

    if (node.setId) {
      items.push(
        { divider: true },
        {
          label: `🗑 Delete Set "${node.label}"`,
          danger: true,
          onClick: () => {
            inspector.deleteSavedSet?.(node.setId);
            renderSelectionTree();
          },
        },
      );
    }

    showPopupMenuAt(x, y, items);
  }

  async function emitSelectionFromKeys(keys = [], { toggle = false, additive = false, focus = false } = {}) {
    let nextSet;
    if (toggle) {
      nextSet = new Set(selectedKeySet);
      const allPresent = keys.every((k) => nextSet.has(k));
      if (allPresent) keys.forEach((k) => nextSet.delete(k));
      else keys.forEach((k) => nextSet.add(k));
    } else if (additive) {
      nextSet = new Set([...selectedKeySet, ...keys]);
    } else {
      nextSet = new Set(keys);
    }

    const arr = Array.from(nextSet);
    if (treeMode !== "custom") {
      selectedKeySet = nextSet;
      renderSelectionTree();
    }
    const ok = await onSelectKeys?.(arr, { toggle, additive, focus });
    if (typeof getSelectedKeys === "function") {
      const confirmed = getSelectedKeys();
      if (Array.isArray(confirmed)) {
        selectedKeySet = new Set(confirmed);
      } else if (ok !== false) {
        selectedKeySet = nextSet;
      }
    } else if (ok !== false) {
      selectedKeySet = nextSet;
    }
    renderSelectionTree();
    if (focus && ok !== false && arr.length > 0) {
      await onViewportAction?.(arr, "focus");
    }
    return ok !== false;
  }

  // ── FIND ITEMS RENDERING & EXECUTION ──
  function computeActiveScopeKeys() {
    if (checkedScopeNodeIds.size === 0) return null;
    const union = new Set();
    for (const nodeId of checkedScopeNodeIds) {
      const keys = scopeNodeKeysLookup.get(nodeId) || [];
      for (const k of keys) union.add(k);
    }
    return union;
  }

  function renderFindScopeTree() {
    if (!findOpen) return;
    const nodes = inspector.getTree?.(findScopeMode) || [];
    if (expandedScopeIds.size === 0) {
      for (const n of nodes) expandedScopeIds.add(n.id);
    }

    scopeTreeBody.innerHTML = "";
    const registerLookup = (list) => {
      for (const n of list) {
        scopeNodeKeysLookup.set(n.id, n.elementKeys);
        if (n.children?.length) registerLookup(n.children);
      }
    };
    registerLookup(nodes);

    if (checkedScopeNodeIds.size === 0) {
      scopeHint.textContent = "Scope: All visible models";
    } else {
      const scopedCount = computeActiveScopeKeys()?.size || 0;
      scopeHint.textContent = `Scope: ${checkedScopeNodeIds.size} branch(es) (${scopedCount} items)`;
    }

    const renderScopeNodes = (list, depth) => {
      for (const node of list) {
        if (node.kind === "instance") continue; // Scope tree stops at Type/Value level
        const nonLeafChildren = (node.children || []).filter((c) => c.kind !== "instance");
        const hasChildren = nonLeafChildren.length > 0;
        const expanded = expandedScopeIds.has(node.id);

        const row = doc.createElement("div");
        row.style.cssText =
          `display:flex;align-items:center;gap:4px;padding:2px 4px 2px ${4 + depth * 11}px;` +
          "border-radius:3px;font-size:11px;user-select:none;";

        const caret = doc.createElement("span");
        caret.textContent = hasChildren ? (expanded ? "▾" : "▸") : " ";
        caret.style.cssText = "width:11px;text-align:center;color:#94a3b8;cursor:pointer;font-size:10px;";
        if (hasChildren) {
          caret.addEventListener("click", () => {
            if (expandedScopeIds.has(node.id)) expandedScopeIds.delete(node.id);
            else expandedScopeIds.add(node.id);
            renderFindScopeTree();
          });
        }

        const chk = doc.createElement("input");
        chk.type = "checkbox";
        chk.checked = checkedScopeNodeIds.has(node.id);
        chk.addEventListener("change", () => {
          if (chk.checked) checkedScopeNodeIds.add(node.id);
          else checkedScopeNodeIds.delete(node.id);
          renderFindScopeTree();
        });

        const lbl = doc.createElement("span");
        lbl.textContent = `${node.label} (${node.count})`;
        lbl.title = node.label;
        lbl.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;";
        lbl.addEventListener("click", () => {
          chk.checked = !chk.checked;
          if (chk.checked) checkedScopeNodeIds.add(node.id);
          else checkedScopeNodeIds.delete(node.id);
          renderFindScopeTree();
        });

        appendAll(row, caret, chk, lbl);
        scopeTreeBody.appendChild(row);
        if (hasChildren && expanded) renderScopeNodes(nonLeafChildren, depth + 1);
      }
    };
    renderScopeNodes(nodes, 0);
  }

  function buildFindItemsCatalogBuckets() {
    const structured = typeof inspector.getCustomFieldCatalog === "function"
      ? inspector.getCustomFieldCatalog()
      : null;
    const buckets = new Map(); // bucketKey -> { key, label, namespace, origin, category, props: Set<string> }

    const ensureBucket = (namespace, origin, category, label) => {
      const key = JSON.stringify([namespace, origin, category]);
      if (!buckets.has(key)) {
        buckets.set(key, { key, label, namespace, origin, category, props: new Set() });
      }
      return buckets.get(key);
    };

    // Always seed pinned normalized buckets first
    const idBucket = ensureBucket("identity", "core", "Identity", "Identity");
    for (const p of ["Family", "Type", "IFC Class", "Storey", "Name", "Model", "GlobalId"]) idBucket.props.add(p);
    const dimBucket = ensureBucket("dimensions", "normalized", "Dimensions", "Dimensions (Normalized)");
    for (const p of ["Width", "Height", "Length", "Diameter"]) dimBucket.props.add(p);

    if (Array.isArray(structured) && structured.length > 0) {
      for (const f of structured) {
        if (!f?.property) continue;
        const ns = f.namespace || "native";
        const orig = f.origin || "effective";
        const cat = f.category || "";
        let label = cat;
        if (ns === "identity") label = "Identity";
        else if (ns === "dimensions") label = "Dimensions (Normalized)";
        else if (ns === "engineering") label = cat || "CCP_TRAY_SYSTEM";
        else {
          const origSuffix = orig === "instance" ? "Instance" : orig === "type" ? "Type" : orig === "unknown" ? "Unknown" : "Effective";
          label = `${cat} · ${origSuffix}`;
        }
        ensureBucket(ns, orig, cat, label).props.add(f.property);
      }
    } else {
      const legacy = inspector.getPropertyCatalog?.() || {};
      for (const [cat, propsObj] of Object.entries(legacy)) {
        const isId = cat === "Identity";
        const isDim = cat === "Dimensions";
        const isEng = cat === "CCP_TRAY_SYSTEM";
        const b = ensureBucket(
          isId ? "identity" : isDim ? "dimensions" : isEng ? "engineering" : "native",
          isId ? "core" : isDim ? "normalized" : "effective",
          cat,
          isDim ? "Dimensions (Normalized)" : cat,
        );
        for (const p of Object.keys(propsObj || {})) b.props.add(p);
      }
    }

    // Sort: Identity, Dimensions (Normalized), CCP_TRAY_SYSTEM, then native alphabetically
    const pinnedKeys = [
      JSON.stringify(["identity", "core", "Identity"]),
      JSON.stringify(["dimensions", "normalized", "Dimensions"]),
      JSON.stringify(["engineering", "effective", "CCP_TRAY_SYSTEM"]),
    ];
    return Array.from(buckets.values()).sort((a, b) => {
      const ia = pinnedKeys.indexOf(a.key);
      const ib = pinnedKeys.indexOf(b.key);
      if (ia !== -1 || ib !== -1) {
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      }
      return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" });
    });
  }

  function resolveRuleBucketKey(rule, bucketList) {
    if (rule.namespace && rule.origin) {
      const exact = JSON.stringify([rule.namespace, rule.origin, rule.category || ""]);
      if (bucketList.some((b) => b.key === exact)) return exact;
    }
    const cat = String(rule.category || "").trim();
    if (cat === "Identity") return JSON.stringify(["identity", "core", "Identity"]);
    if (cat === "Dimensions" && ["width", "height", "length", "diameter"].includes(String(rule.property || "").toLowerCase())) {
      return JSON.stringify(["dimensions", "normalized", "Dimensions"]);
    }
    if (cat === "CCP_TRAY_SYSTEM") return JSON.stringify(["engineering", "effective", "CCP_TRAY_SYSTEM"]);
    // Prefer native instance bucket if available for a category
    const instKey = JSON.stringify(["native", "instance", cat]);
    if (bucketList.some((b) => b.key === instKey)) return instKey;
    const anyMatch = bucketList.find((b) => b.category === cat);
    return anyMatch ? anyMatch.key : JSON.stringify(["native", rule.origin || "effective", cat]);
  }

  function renderFindRulesTable() {
    if (!findOpen) return;
    const legacyCatalog = inspector.getPropertyCatalog?.() || {};
    const bucketList = buildFindItemsCatalogBuckets();
    const bucketByKey = new Map(bucketList.map((b) => [b.key, b]));

    rulesListWrap.innerHTML = "";
    datalistContainer.innerHTML = "";

    findRules.forEach((rule, idx) => {
      const row = doc.createElement("div");
      row.setAttribute("data-rule-index", String(idx));
      row.style.cssText =
        "display:grid;grid-template-columns:52px 1.25fr 1.05fr 78px 1.2fr 24px;gap:5px;align-items:center;";

      const inputStyle =
        "width:100%;min-width:0;background:#1e293b;color:#f8fafc;border:1px solid #475569;" +
        "border-radius:4px;padding:4px 5px;font-size:11px;";

      // 1. Operator (blank on first row, AND / OR on subsequent rows)
      let opEl;
      if (idx === 0) {
        opEl = doc.createElement("span");
        opEl.textContent = "WHERE";
        opEl.style.cssText = "font-size:10px;color:#64748b;font-weight:700;text-align:center;";
      } else {
        opEl = doc.createElement("select");
        opEl.style.cssText = inputStyle;
        for (const op of ["AND", "OR"]) {
          const o = doc.createElement("option");
          o.value = op;
          o.textContent = op;
          if ((rule.op || "AND") === op) o.selected = true;
          opEl.appendChild(o);
        }
        opEl.addEventListener("change", () => {
          rule.op = opEl.value;
        });
      }

      // 2. Origin-aware Category select
      const curBucketKey = resolveRuleBucketKey(rule, bucketList);
      const curBucket = bucketByKey.get(curBucketKey);
      if (curBucket && (!rule.namespace || !rule.origin)) {
        rule.namespace = curBucket.namespace;
        rule.origin = curBucket.origin;
        rule.category = curBucket.category;
      }

      const catSel = doc.createElement("select");
      catSel.setAttribute("aria-label", `Find rule ${idx + 1} category`);
      catSel.style.cssText = inputStyle;
      let hasCurBucket = false;
      for (const b of bucketList) {
        const o = doc.createElement("option");
        o.value = b.key;
        o.textContent = b.label;
        if (b.key === curBucketKey) {
          o.selected = true;
          hasCurBucket = true;
        }
        catSel.appendChild(o);
      }
      if (!hasCurBucket && rule.category) {
        const o = doc.createElement("option");
        o.value = curBucketKey;
        o.textContent = rule.category;
        o.selected = true;
        catSel.appendChild(o);
      }

      // 3. Property select
      const propSel = doc.createElement("select");
      propSel.setAttribute("aria-label", `Find rule ${idx + 1} property`);
      propSel.style.cssText = inputStyle;
      const bucketProps = curBucket ? Array.from(curBucket.props) : Object.keys(legacyCatalog[rule.category] || {});
      const effectiveProps = Array.from(new Set([...bucketProps, rule.property].filter(Boolean)))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
      for (const p of effectiveProps) {
        const o = doc.createElement("option");
        o.value = p;
        o.textContent = p;
        if (p === rule.property) o.selected = true;
        propSel.appendChild(o);
      }

      // 4. Condition select
      const condSel = doc.createElement("select");
      condSel.setAttribute("aria-label", `Find rule ${idx + 1} condition`);
      condSel.style.cssText = inputStyle;
      for (const c of CONDITIONS) {
        const o = doc.createElement("option");
        o.value = c.value;
        o.textContent = c.label;
        if (c.value === (rule.condition || "=")) o.selected = true;
        condSel.appendChild(o);
      }

      // 5. Value input with distinct-values autocomplete datalist
      const listId = `nw-val-list-${idx}`;
      const dList = doc.createElement("datalist");
      dList.id = listId;
      const distinctVals =
        typeof inspector.getCustomFieldSuggestions === "function"
          ? inspector.getCustomFieldSuggestions({
              targetRuleIndex: 0,
              rules: [{ namespace: rule.namespace, origin: rule.origin, category: rule.category, property: rule.property, condition: "=", value: "" }],
              filterText: "",
              limit: 120,
            })
          : legacyCatalog[rule.category]?.[rule.property] || [];
      for (const v of distinctVals) {
        const o = doc.createElement("option");
        o.value = v;
        dList.appendChild(o);
      }
      datalistContainer.appendChild(dList);

      const valInput = doc.createElement("input");
      valInput.type = "text";
      valInput.setAttribute("aria-label", `Find rule ${idx + 1} value`);
      valInput.setAttribute("list", listId);
      valInput.value = rule.value ?? "";
      valInput.disabled = rule.condition === "defined" || rule.condition === "undefined";
      valInput.placeholder =
        rule.namespace === "dimensions" ? "e.g. 200 mm or 200" : "Select or type value…";
      valInput.style.cssText = inputStyle;

      // 6. Delete row button
      const btnDel = doc.createElement("button");
      btnDel.type = "button";
      btnDel.textContent = "✕";
      btnDel.title = "Remove condition";
      btnDel.disabled = findRules.length <= 1;
      btnDel.style.cssText =
        "background:transparent;color:#94a3b8;border:none;cursor:pointer;font-size:12px;padding:2px;";

      catSel.addEventListener("change", () => {
        const nextBucket = bucketByKey.get(catSel.value);
        if (nextBucket) {
          rule.namespace = nextBucket.namespace;
          rule.origin = nextBucket.origin;
          rule.category = nextBucket.category;
          const nextProps = Array.from(nextBucket.props).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
          rule.property = nextProps[0] || "";
        } else {
          rule.namespace = "native";
          rule.origin = "effective";
          rule.category = catSel.value;
          rule.property = "";
        }
        rule.value = "";
        renderFindRulesTable();
      });

      propSel.addEventListener("change", () => {
        rule.property = propSel.value;
        renderFindRulesTable();
      });

      condSel.addEventListener("change", () => {
        rule.condition = condSel.value;
        valInput.disabled = rule.condition === "defined" || rule.condition === "undefined";
      });

      valInput.addEventListener("input", () => {
        rule.value = valInput.value;
      });
      valInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void runFindAll();
        }
      });

      btnDel.addEventListener("click", () => {
        if (findRules.length <= 1) return;
        findRules.splice(idx, 1);
        renderFindRulesTable();
      });

      appendAll(row, opEl, catSel, propSel, condSel, valInput, btnDel);
      rulesListWrap.appendChild(row);
    });
  }

  function executeFindQuery() {
    const scopeKeys = computeActiveScopeKeys();
    const tol = Math.max(0, Number(tolInput.value) || 0);
    findToleranceMm = tol;
    findMatchCase = Boolean(chkMatchCase.checked);

    const matches =
      inspector.findItems?.({
        scopeKeys,
        rules: findRules,
        toleranceMm: findToleranceMm,
        matchCase: findMatchCase,
      }) || [];
    lastFindMatches = matches;
    return matches;
  }

  async function runFindAll() {
    const matches = executeFindQuery();
    findCycleIndex = matches.length > 0 ? 0 : -1;
    findStatusText.textContent =
      matches.length > 0
        ? `Selected ${matches.length} matching element${matches.length === 1 ? "" : "s"} in 3D`
        : "0 elements matched current conditions";
    await emitSelectionFromKeys(matches.map((m) => m.key));
    return matches;
  }

  async function runFindStep(resetFirst = false) {
    const matches = executeFindQuery();
    if (matches.length === 0) {
      findCycleIndex = -1;
      findStatusText.textContent = "0 elements matched current conditions";
      await emitSelectionFromKeys([]);
      return null;
    }
    if (resetFirst || findCycleIndex < 0 || findCycleIndex >= matches.length) {
      findCycleIndex = 0;
    } else {
      findCycleIndex = (findCycleIndex + 1) % matches.length;
    }
    const target = matches[findCycleIndex];
    findStatusText.textContent = `Match ${findCycleIndex + 1} of ${matches.length}: ${target.family} (${target.name})`;
    await emitSelectionFromKeys([target.key], { focus: true });
    return target;
  }

  function fillRulesFromActiveSelection() {
    const currentKeys = getSelectedKeys?.() || Array.from(selectedKeySet);
    const firstKey = currentKeys[0];
    const rec = firstKey ? inspector.getRecordByKey?.(firstKey) : null;
    if (!rec) {
      findStatusText.textContent = "Select an element in 3D first to auto-fill its Family & Dimensions";
      return false;
    }
    const nextRules = [
      { op: "AND", category: "Identity", property: "Family", condition: "=", value: rec.family },
    ];
    if (rec.properties?.Dimensions?.Width) {
      nextRules.push({
        op: "AND",
        category: "Dimensions",
        property: "Width",
        condition: "=",
        value: rec.properties.Dimensions.Width,
      });
    } else if (rec.properties?.Dimensions?.Diameter) {
      nextRules.push({
        op: "AND",
        category: "Dimensions",
        property: "Diameter",
        condition: "=",
        value: rec.properties.Dimensions.Diameter,
      });
    } else if (rec.properties?.Dimensions?.Height) {
      nextRules.push({
        op: "AND",
        category: "Dimensions",
        property: "Height",
        condition: "=",
        value: rec.properties.Dimensions.Height,
      });
    } else {
      nextRules.push({
        op: "AND",
        category: "Identity",
        property: "Type",
        condition: "=",
        value: rec.typeName,
      });
    }
    findRules = nextRules;
    renderFindRulesTable();
    const preview = executeFindQuery();
    findStatusText.textContent = `Auto-filled from #${rec.localId} (${preview.length} matching in model)`;
    return true;
  }

  // ── WIRE CONTROLS ──
  let browseMode = "standard";
  const filtersByMode = new Map();
  function switchMode(mode) {
    if (!modeOptions.some(([value]) => value === mode)) return;
    if (mode !== treeMode) {
      if (customSearchDebounce !== null) clearTimeout(customSearchDebounce);
      customSearchDebounce = null;
      filtersByMode.set(treeMode, treeFilter);
      treeFilter = filtersByMode.get(mode) || "";
      treeFilterInput.value = treeFilter;
      if (mode !== "custom") expandedTreeIds.clear();
    }
    treeMode = modeSelect.value = mode;
    if (mode !== "sets") browseMode = mode;
  }

  modeSelect.addEventListener("change", () => {
    switchMode(modeSelect.value);
    renderSelectionTree();
    onOpenStateChange?.();
  });

  btnPinDock.addEventListener("click", () => {
    treeDockedRight = !treeDockedRight;
    btnPinDock.textContent = treeDockedRight ? "📌" : "❐";
    applyTreePanelGeometry();
  });

  btnTreeClose.addEventListener("click", () => closeTree());

  treeFilterInput.addEventListener("input", () => {
    treeFilter = treeFilterInput.value;
    if (treeMode === "custom") {
      if (customSearchDebounce !== null) clearTimeout(customSearchDebounce);
      customSearchDebounce = setTimeout(() => {
        customSearchDebounce = null;
        renderSelectionTree();
      }, 150);
    } else {
      renderSelectionTree();
    }
  });

  btnExpandTop.addEventListener("click", () => {
    const exp = activeExpandedSet();
    const nodes = getCurrentTreeResult().nodes || [];
    for (const n of nodes) {
      exp.add(n.id);
      for (const c of n.children || []) exp.add(c.id);
    }
    renderSelectionTree();
  });

  btnCollapseAll.addEventListener("click", () => {
    const exp = activeExpandedSet();
    exp.clear();
    // Prevent autoSeed from immediately re-opening root by adding a sentinel
    exp.add("__collapsed__");
    renderSelectionTree();
  });

  btnSaveSelSet.addEventListener("click", () => {
    const keys = Array.from(selectedKeySet);
    if (keys.length === 0) return;
    const defaultName = `Selection (${keys.length} items)`;
    const win = doc.defaultView;
    const name = typeof win?.prompt === "function" ? win.prompt("Selection Set name:", defaultName) : defaultName;
    if (name === null) return;
    inspector.saveSelectionSet?.({ name: name || defaultName, elementKeys: keys });
    renderSelectionTree();
  });

  btnTreeFind.addEventListener("click", () => openFind());
  btnTreeGhost.addEventListener("click", () => void onViewportAction?.(Array.from(selectedKeySet), "ghost"));
  btnTreeIsolate.addEventListener("click", () => void onViewportAction?.(Array.from(selectedKeySet), "isolate"));
  btnTreeHide.addEventListener("click", () => void onViewportAction?.(Array.from(selectedKeySet), "hide"));
  btnTreeFocus.addEventListener("click", () => void onViewportAction?.(Array.from(selectedKeySet), "focus"));

  // Find Items controls
  btnFindClose.addEventListener("click", () => closeFind());
  btnFillFromSelection.addEventListener("click", () => fillRulesFromActiveSelection());
  scopeModeSelect.addEventListener("change", () => {
    findScopeMode = scopeModeSelect.value;
    expandedScopeIds.clear();
    renderFindScopeTree();
  });
  btnClearScope.addEventListener("click", () => {
    checkedScopeNodeIds.clear();
    renderFindScopeTree();
  });
  btnAddRule.addEventListener("click", () => {
    findRules.push({ op: "AND", category: "Dimensions", property: "Width", condition: "=", value: "" });
    renderFindRulesTable();
  });
  btnPresetFamWidth.addEventListener("click", () => {
    if (!fillRulesFromActiveSelection()) {
      findRules = [
        { op: "AND", category: "Identity", property: "Family", condition: "=", value: "" },
        { op: "AND", category: "Dimensions", property: "Width", condition: "=", value: "" },
      ];
      renderFindRulesTable();
    }
  });
  btnClearRules.addEventListener("click", () => {
    findRules = [{ op: "AND", category: "Identity", property: "Family", condition: "=", value: "" }];
    checkedScopeNodeIds.clear();
    renderFindScopeTree();
    renderFindRulesTable();
    findStatusText.textContent = "Rules cleared";
  });
  btnFindFirst.addEventListener("click", () => void runFindStep(true));
  btnFindNext.addEventListener("click", () => void runFindStep(false));
  btnFindAll.addEventListener("click", () => void runFindAll());
  btnSaveSearchSet.addEventListener("click", () => {
    const matches = executeFindQuery();
    const summary = findRules
      .filter((r) => String(r.value || "").trim())
      .map((r) => `${r.property}=${r.value}`)
      .join(" & ");
    const defaultName = summary || `Search Set (${matches.length})`;
    const win = doc.defaultView;
    const name = typeof win?.prompt === "function" ? win.prompt("Search Set name:", defaultName) : defaultName;
    if (name === null) return;
    inspector.saveSearchSet?.({
      name: name || defaultName,
      rules: findRules,
      toleranceMm: Number(tolInput.value) || 1.0,
      matchCase: Boolean(chkMatchCase.checked),
    });
    findStatusText.textContent = `Saved Search Set "${name || defaultName}" (${matches.length} matches)`;
    if (treeOpen && treeMode === "sets") renderSelectionTree();
  });

  // Subscribe to live index updates (coalesced per microtask)
  const unsubInspector = inspector.onChange?.(() => {
    if (pendingChangeFlush) return;
    pendingChangeFlush = true;
    Promise.resolve().then(() => {
      pendingChangeFlush = false;
      customControls?.refreshCatalogIfIdle?.();
      if (treeOpen) renderSelectionTree();
      if (findOpen) {
        renderFindScopeTree();
        renderFindRulesTable();
      }
    });
  });

  // ── PUBLIC WORKSPACE API ──
  function openTree(mode = treeMode) {
    switchMode(mode);
    selectedKeySet = new Set(getSelectedKeys());
    treeOpen = true;
    if (hostedTree) {
      rightSidebarHost.activate("tree");
    } else {
      applyTreePanelGeometry();
      renderSelectionTree();
    }
    onOpenStateChange?.();
  }

  function closeTree() {
    if (!treeOpen) return;
    treeOpen = false;
    if (hostedTree) {
      if (rightSidebarHost.getActiveId() === "tree") rightSidebarHost.close();
    } else {
      applyTreePanelGeometry();
    }
    onOpenStateChange?.();
  }

  function toggleTree() {
    if (treeOpen) closeTree();
    else openTree();
    return treeOpen;
  }

  function openFind({ prefillFromSelection = false } = {}) {
    findOpen = true;
    findDialog.style.display = "flex";
    if (prefillFromSelection) {
      fillRulesFromActiveSelection();
    }
    renderFindScopeTree();
    renderFindRulesTable();
    onOpenStateChange?.();
  }

  function closeFind() {
    if (!findOpen) return;
    findOpen = false;
    findDialog.style.display = "none";
    onOpenStateChange?.();
  }

  function toggleFind() {
    if (findOpen) closeFind();
    else openFind({ prefillFromSelection: true });
    return findOpen;
  }

  function openSelectSameMenu({ anchorEl = null, clientX = null, clientY = null } = {}) {
    let x = clientX;
    let y = clientY;
    if ((x == null || y == null) && anchorEl?.getBoundingClientRect) {
      const r = anchorEl.getBoundingClientRect();
      x = r.left;
      y = r.bottom + 4;
    }
    if (x == null || y == null) {
      x = 340;
      y = resolveRibbonBottomPx(doc) + 6;
    }

    const keys = getSelectedKeys?.() || Array.from(selectedKeySet);
    const firstKey = keys[0];
    const parsed = firstKey ? inspector.getRecordByKey?.(firstKey) : null;

    if (!parsed) {
      showPopupMenuAt(x, y, [
        { label: "Select an element in 3D to match Same…", disabled: true },
        { divider: true },
        { label: "🌳 Open Selection Tree", onClick: () => openTree(browseMode) },
        { label: "🔍 Open Find Items…", onClick: () => openFind() },
      ]);
      return;
    }

    const presets = inspector.getSelectSamePresets?.(parsed.modelId, parsed.localId) || [];
    const menuItems = presets.map((p) => ({
      label: `⚡ ${p.label}`,
      badge: p.count,
      onClick: () => void emitSelectionFromKeys(p.elementKeys),
    }));

    menuItems.push(
      { divider: true },
      {
        label: "🔍 Custom Find Items from Selection…",
        onClick: () => openFind({ prefillFromSelection: true }),
      },
    );

    showPopupMenuAt(x, y, menuItems);
  }

  function syncSelection(keys = [], { reveal = false } = {}) {
    selectedKeySet = new Set(keys);
    if (!treeOpen) return;

    if (reveal && keys.length === 1) {
      // Auto-expand ancestor nodes containing the selected key
      const nodes = inspector.getTree?.(treeMode, { filterText: treeFilter }) || [];
      const expandPath = (list) => {
        for (const n of list) {
          if (n.elementKeys?.includes(keys[0])) {
            if (n.children?.length) {
              expandedTreeIds.add(n.id);
              expandPath(n.children);
            }
            return true;
          }
        }
        return false;
      };
      expandedTreeIds.delete("__collapsed__");
      expandPath(nodes);
    }

    renderSelectionTree();

    if (reveal && keys.length === 1) {
      const rows = treeBody.querySelectorAll?.("[data-tree-node-id]") || [];
      for (const r of rows) {
        if (String(r.getAttribute?.("data-tree-node-id") || "").endsWith(`/${keys[0]}`)) {
          r.scrollIntoView?.({ block: "nearest" });
          break;
        }
      }
    }
  }

  function refresh() {
    if (treeOpen) renderSelectionTree();
    if (findOpen) {
      renderFindScopeTree();
      renderFindRulesTable();
    }
  }

  function destroy() {
    if (customSearchDebounce !== null) {
      clearTimeout(customSearchDebounce);
      customSearchDebounce = null;
    }
    customControls?.dispose?.();
    unsubInspector?.();
    eventRoot?.removeEventListener?.("pointermove", onDocPointerMove);
    eventRoot?.removeEventListener?.("pointerup", onDocPointerUp);
    eventRoot?.removeEventListener?.("pointerdown", onDocPointerDownCapture, true);
    treePanel.remove?.();
    findDialog.remove?.();
    popupMenu.remove?.();
  }

  applyTreePanelGeometry();

  return {
    isTreeOpen: () => treeOpen,
    isSetsOpen: () => treeOpen && treeMode === "sets",
    toggleSets: () => treeOpen && treeMode === "sets" ? closeTree() : openTree("sets"),
    toggleBrowse: () => treeOpen && treeMode !== "sets" ? closeTree() : openTree(browseMode),
    isFindOpen: () => findOpen,
    isPopupOpen: () => popupMenu.style.display !== "none",
    openTree,
    closeTree,
    toggleTree,
    openFind,
    closeFind,
    toggleFind,
    openSelectSameMenu,
    closeSelectSameMenu: closePopupMenu,
    syncSelection,
    refresh,
    destroy,
  };
}
