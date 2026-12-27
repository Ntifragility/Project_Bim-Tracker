// packages/ribbon-chrome/src/right-sidebar-host.js
// Shared Navisworks-style right sidebar shell (Selection Tree, Find Tags, Saved Viewpoints).
// Provides one host, 28px title strip, dock/float geometry, 260-560px resize grip,
// scoped light/dark CSS variables, original SVG icons, and keyboard/focus lifecycle.
// Zero Three.js / viewer-core dependencies.

import { attachPointerDrag } from "./pointer-drag.js";

const STYLE_ID = "rc-right-sidebar-styles";

export const RS_SVG_ICONS = {
  file:
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="square" aria-hidden="true">' +
    '<path d="M3 1.5h6.5L13 5v9.5H3z"/><path d="M9.5 1.5V5H13"/></svg>',
  group:
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="square" aria-hidden="true">' +
    '<path d="M1.5 3.5h4.5l1.5 1.5h7v7.5h-13z"/></svg>',
  object:
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="miter" aria-hidden="true">' +
    '<polygon points="8,2 14,8 8,14 2,8"/></svg>',
  camera:
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="square" aria-hidden="true">' +
    '<path d="M1.5 4.5h3l1-1.5h5l1 1.5h3v8h-13z"/><circle cx="8" cy="8.5" r="2.3"/></svg>',
  set:
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="square" aria-hidden="true">' +
    '<rect x="2" y="2.5" width="7" height="7"/><path d="M6.5 11.5h7.5V5"/></svg>',
  search:
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="square" aria-hidden="true">' +
    '<circle cx="7" cy="7" r="4.5"/><line x1="10.5" y1="10.5" x2="14" y2="14"/></svg>',
  dock:
    '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">' +
    '<rect x="1.5" y="2" width="13" height="12"/><line x1="10" y1="2" x2="10" y2="14"/></svg>',
  close:
    '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">' +
    '<line x1="3.5" y1="3.5" x2="12.5" y2="12.5"/><line x1="12.5" y1="3.5" x2="3.5" y2="12.5"/></svg>',
};

const RIGHT_SIDEBAR_CSS = `
.rc-right-sidebar {
  --rs-bg: #ffffff;
  --rs-chrome: #f2f3f5;
  --rs-border: #c7ccd2;
  --rs-text: #20252b;
  --rs-muted: #4a5568;
  --rs-hover: #eaf3fc;
  --rs-selected: #cce5ff;
  --rs-selected-text: #14191f;
  --rs-partial: #e8f3fc;
  --rs-accent: #005a9e;
  --rs-input-bg: #ffffff;
  --rs-btn-bg: #f8f9fa;
  --rs-btn-hover: #e5ecf4;
  --rs-guide: #c7ccd2;
  --rs-focus: #005499;
  --rs-shadow: -2px 0 8px rgba(15, 23, 42, 0.08);

  position: fixed;
  display: flex;
  flex-direction: column;
  background: var(--rs-bg);
  color: var(--rs-text);
  border-left: 1px solid var(--rs-border);
  box-shadow: var(--rs-shadow);
  font-family: "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
  font-size: 12px;
  line-height: 1.35;
  box-sizing: border-box;
  z-index: 118;
  overflow: hidden;
}

.rc-right-sidebar[hidden] {
  display: none !important;
}

.rc-right-sidebar[data-docked="false"] {
  border: 1px solid var(--rs-border);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.22);
}

.rc-right-sidebar[data-overlay="true"] {
  border-left: 1px solid var(--rs-border);
  box-shadow: -6px 0 22px rgba(15, 23, 42, 0.26);
}

.rc-right-sidebar[data-rs-theme="dark"],
[data-theme="dark"] .rc-right-sidebar,
body.dark-theme .rc-right-sidebar,
body.dark-mode .rc-right-sidebar {
  --rs-bg: #0f172a;
  --rs-chrome: #162032;
  --rs-border: #334155;
  --rs-text: #e2e8f0;
  --rs-muted: #94a3b8;
  --rs-hover: #1e293b;
  --rs-selected: #1d4ed8;
  --rs-selected-text: #f8fafc;
  --rs-partial: rgba(56, 189, 248, 0.2);
  --rs-accent: #38bdf8;
  --rs-input-bg: #1e293b;
  --rs-btn-bg: #1e293b;
  --rs-btn-hover: #293548;
  --rs-guide: #475569;
  --rs-focus: #38bdf8;
  --rs-shadow: -4px 0 16px rgba(0, 0, 0, 0.4);
}

.rc-right-sidebar *,
.rc-right-sidebar *::before,
.rc-right-sidebar *::after {
  box-sizing: border-box;
}

.rc-right-sidebar ::selection {
  background: var(--rs-selected);
  color: var(--rs-selected-text);
}

.rc-right-sidebar :focus-visible {
  outline: 2px solid var(--rs-focus);
  outline-offset: -2px;
}

.rc-rs-grip {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: 5px;
  cursor: ew-resize;
  z-index: 5;
}

.rc-rs-grip:hover {
  background: rgba(0, 112, 192, 0.25);
}

.rc-rs-header {
  height: 28px;
  min-height: 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 6px 0 10px;
  background: var(--rs-chrome);
  border-bottom: 1px solid var(--rs-border);
  flex-shrink: 0;
}

.rc-rs-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.rc-rs-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--rs-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: text;
}

.rc-rs-count {
  font-size: 11px;
  color: var(--rs-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.rc-rs-header-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.rc-rs-icon-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: transparent;
  color: var(--rs-text);
  border: 1px solid transparent;
  border-radius: 0;
  cursor: pointer;
  font-size: 11px;
  line-height: 1;
}

.rc-rs-icon-btn:hover:not(:disabled) {
  background: var(--rs-btn-hover);
  border-color: var(--rs-border);
}

.rc-rs-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.rc-rs-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--rs-bg);
}

.rc-rs-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rc-rs-pane[hidden] {
  display: none !important;
}

/* Shared compact controls bar inside hosted panes */
.rc-right-sidebar .rc-rs-controls {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  background: var(--rs-chrome);
  border-bottom: 1px solid var(--rs-border);
  flex-shrink: 0;
  max-height: 46vh;
  overflow-y: auto;
}

.rc-right-sidebar .rc-rs-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rc-right-sidebar .rc-rs-input,
.rc-right-sidebar .rc-rs-select {
  height: 25px;
  min-width: 0;
  padding: 2px 6px;
  background: var(--rs-input-bg);
  color: var(--rs-text);
  border: 1px solid var(--rs-border);
  border-radius: 0;
  font-family: inherit;
  font-size: 12px;
  outline: none;
}

.rc-right-sidebar .rc-rs-input:focus,
.rc-right-sidebar .rc-rs-select:focus {
  border-color: var(--rs-accent);
}

.rc-right-sidebar .rc-rs-btn {
  height: 25px;
  padding: 0 8px;
  background: var(--rs-btn-bg);
  color: var(--rs-text);
  border: 1px solid var(--rs-border);
  border-radius: 0;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.rc-right-sidebar .rc-rs-btn:hover:not(:disabled) {
  background: var(--rs-btn-hover);
  border-color: var(--rs-accent);
}

.rc-right-sidebar .rc-rs-btn[data-active="true"],
.rc-right-sidebar .rc-rs-btn[aria-pressed="true"] {
  background: var(--rs-selected);
  color: var(--rs-selected-text);
  border-color: var(--rs-accent);
  font-weight: 600;
}

.rc-right-sidebar .rc-rs-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.rc-right-sidebar .rc-rs-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--rs-bg);
  padding: 3px 0;
}

.rc-right-sidebar .rc-rs-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  background: var(--rs-chrome);
  border-top: 1px solid var(--rs-border);
  flex-shrink: 0;
  flex-wrap: wrap;
}

/* Navisworks compact desktop tree rows with outlined +/- squares & dotted guides */
.rc-right-sidebar .rc-rs-tree-row {
  position: relative;
  display: flex;
  align-items: center;
  height: 23px;
  min-height: 23px;
  padding-right: 8px;
  padding-left: calc(4px + var(--rs-depth, 0) * 16px);
  color: var(--rs-text);
  background: transparent;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  min-width: max-content;
}

.rc-right-sidebar .rc-rs-tree-row:hover {
  background: var(--rs-hover);
}

.rc-right-sidebar .rc-rs-tree-row[data-selected="all"] {
  background: var(--rs-selected);
  color: var(--rs-selected-text);
}

.rc-right-sidebar .rc-rs-tree-row[data-selected="partial"] {
  background: var(--rs-partial);
  box-shadow: inset 2px 0 0 var(--rs-accent);
}

.rc-right-sidebar .rc-rs-tree-row[data-root="true"] .rc-rs-label {
  font-weight: 600;
}

.rc-right-sidebar .rc-rs-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  border-left: 1px dotted var(--rs-guide);
  pointer-events: none;
}

.rc-right-sidebar .rc-rs-disclosure {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
  color: var(--rs-muted);
}

.rc-right-sidebar .rc-rs-disclosure-box {
  width: 11px;
  height: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--rs-muted);
  background: var(--rs-bg);
  color: var(--rs-text);
  font-size: 10px;
  line-height: 1;
  font-family: monospace;
}

.rc-right-sidebar .rc-rs-disclosure-leaf {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.rc-right-sidebar .rc-rs-icon {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-right: 4px;
  color: var(--rs-muted);
}

.rc-right-sidebar .rc-rs-tree-row[data-selected="all"] .rc-rs-icon {
  color: var(--rs-selected-text);
}

.rc-right-sidebar .rc-rs-label {
  font-size: 12px;
  color: inherit;
  white-space: nowrap;
  margin-right: 8px;
}

.rc-right-sidebar .rc-rs-row-count {
  margin-left: auto;
  font-size: 11px;
  color: var(--rs-muted);
  font-variant-numeric: tabular-nums;
  padding-left: 8px;
}

.rc-right-sidebar .rc-rs-tree-row[data-selected="all"] .rc-rs-row-count {
  color: var(--rs-selected-text);
  opacity: 0.9;
}

/* Hosted Find Tags dynamic resizable table with guaranteed >= 4.5:1 contrast in light & dark themes */
.rc-right-sidebar .rc-rs-tag-search-table {
  display: flex;
  flex-direction: column;
  min-width: var(--tf-table-min-w, 100%);
  width: max-content;
}

.rc-right-sidebar .rc-rs-tag-search-header {
  position: sticky;
  top: 0;
  z-index: 2;
  display: grid;
  grid-template-columns: var(--tf-grid-cols, 1.25fr 0.9fr 1fr);
  gap: 0;
  padding: 0;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--rs-muted);
  border-bottom: 1px solid var(--rs-border);
  background: var(--rs-chrome);
  text-transform: uppercase;
  user-select: none;
}

.rc-right-sidebar .rc-rs-tag-header-cell {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  padding: 4px 10px 4px 6px;
  border-right: 1px solid transparent;
  overflow: hidden;
}

.rc-right-sidebar .rc-rs-tag-header-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.rc-right-sidebar .rc-rs-tag-col-resize {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 7px;
  cursor: col-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 3;
}

.rc-right-sidebar .rc-rs-tag-col-resize::after {
  content: "";
  width: 1px;
  height: 60%;
  background: var(--rs-border);
}

.rc-right-sidebar .rc-rs-tag-col-resize:hover::after,
.rc-right-sidebar .rc-rs-tag-col-resize:focus-visible::after {
  width: 2px;
  background: var(--rs-accent);
}

.rc-right-sidebar .rc-rs-tag-search-row {
  display: grid;
  grid-template-columns: var(--tf-grid-cols, 1.25fr 0.9fr 1fr);
  gap: 0;
  padding: 0;
  border-radius: 0;
  cursor: pointer;
  align-items: center;
  background: var(--rs-bg);
  color: var(--rs-text);
  border-bottom: 1px solid var(--rs-border);
}

.rc-right-sidebar .rc-rs-tag-search-row:hover {
  background: var(--rs-hover);
  color: var(--rs-text);
}

.rc-right-sidebar .rc-rs-tag-search-row[data-selected="true"] {
  background: var(--rs-selected);
  color: var(--rs-selected-text);
}

.rc-right-sidebar .rc-rs-tag-search-row .rc-rs-tag-cell {
  font: 600 11.5px/1.25 monospace;
  color: inherit;
  padding: 4px 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.rc-right-sidebar .rc-rs-tag-search-row .rc-rs-meta-cell {
  font-size: 11.5px;
  color: inherit;
  padding: 4px 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.rc-right-sidebar .rc-rs-row-drag-handle {
  width: 16px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  color: var(--rs-muted);
  user-select: none;
  flex-shrink: 0;
  font-size: 11px;
  letter-spacing: -1px;
}

.rc-right-sidebar .rc-rs-row-drag-handle:active {
  cursor: grabbing;
  color: var(--rs-accent);
}

/* Hosted Saved Viewpoints flat list overrides */
.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] {
  position: static !important;
  top: auto !important;
  right: auto !important;
  width: 100% !important;
  height: 100% !important;
  max-height: none !important;
  background: var(--rs-bg) !important;
  color: var(--rs-text) !important;
  border: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  backdrop-filter: none !important;
  z-index: auto !important;
}

.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-header] {
  display: none !important;
}

.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-row] {
  border-radius: 0 !important;
  padding: 2px 8px !important;
  min-height: 24px !important;
  background: transparent !important;
  border: none !important;
  border-bottom: 1px solid transparent !important;
  color: var(--rs-text) !important;
}

.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-row]:hover {
  background: var(--rs-hover) !important;
}

.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-row][data-active="true"] {
  background: var(--rs-selected) !important;
  color: var(--rs-selected-text) !important;
}

.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-name] {
  background: var(--rs-input-bg) !important;
  color: var(--rs-text) !important;
  border: 1px solid var(--rs-border) !important;
  border-radius: 0 !important;
  height: 25px !important;
  padding: 2px 6px !important;
}

.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-save],
.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-export],
.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-import] {
  background: var(--rs-btn-bg) !important;
  color: var(--rs-text) !important;
  border: 1px solid var(--rs-border) !important;
  border-radius: 0 !important;
  height: 25px !important;
  padding: 0 8px !important;
  font-weight: 500 !important;
}

.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-save]:hover,
.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-export]:hover,
.rc-right-sidebar .vc-viewpoints-panel[data-hosted="true"] [data-vp-import]:hover {
  background: var(--rs-btn-hover) !important;
  border-color: var(--rs-accent) !important;
}
`;

function ensureStylesInjected(doc) {
  if (!doc || !doc.head) return;
  if (doc.getElementById?.(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = RIGHT_SIDEBAR_CSS;
  doc.head.appendChild(style);
}

function resolveRibbonBottomPx(doc) {
  const ribbon = doc.getElementById?.("ribbon");
  if (ribbon && typeof ribbon.getBoundingClientRect === "function") {
    const rect = ribbon.getBoundingClientRect();
    if (rect && rect.bottom > 20) return Math.ceil(rect.bottom);
    if (ribbon.getAttribute?.("data-rc-collapsed") === "true") return 52;
  }
  return 148;
}

function resolveLeftDockRightPx(doc) {
  const left = doc.getElementById?.("sidebar") || doc.getElementById?.("dock-properties-pane");
  if (left && typeof left.getBoundingClientRect === "function") {
    const rect = left.getBoundingClientRect();
    if (rect && rect.width > 0) return Math.ceil(rect.right);
  }
  return 0;
}

export function createRightSidebarHost({
  host = null,
  defaultWidth = 330,
  minWidth = 260,
  maxWidth = 560,
  minCanvasWidth = 320,
  getWidthPolicy = null,
  onClose = null,
  onResize = null,
  onDockChange = null,
} = {}) {
  const doc = host?.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!doc) {
    return {
      el: null,
      registerPane: () => ({
        paneEl: null,
        setTitle() {},
        setActions() {},
        setContentMode() {},
        setPreferredWidth() {},
      }),
      activate() {},
      close() {},
      getActiveId: () => null,
      isOpen: () => false,
      isDocked: () => true,
      setDocked() {},
      toggleDocked() {},
      getWidth: () => defaultWidth,
      setWidth() {},
      getWidthMode: () => "auto",
      resetToAuto() {},
      setPaneMode() {},
      setPreferredWidth() {},
      setTheme() {},
      updateGeometry() {},
      destroy() {},
    };
  }

  ensureStylesInjected(doc);

  const mountRoot = host || doc.body;
  let activeId = null;
  let docked = true;
  const baseDefaultWidth = Math.max(minWidth, Math.min(maxWidth, Number(defaultWidth) || 330));
  let widthPx = baseDefaultWidth;
  // Separate user width preferences from displayed layout (in-memory only, zero browser storage):
  // prefKey = `${paneId}:${modeKey}` -> { mode: 'auto' | 'manual', manualPx: number | null }
  const widthPrefs = new Map();
  // Intrinsic content widths reported by panes: prefKey -> number (px)
  const contentPreferredWidths = new Map();
  // Active sub-mode per pane: paneId -> string
  const paneModes = new Map();
  let openerEl = null;
  let closingGuard = false;
  let updatingGeometry = false;
  const panes = new Map(); // id -> { paneEl, title, countText, actionsNodes, onShow, onHide }

  const root = doc.createElement("aside");
  root.id = "rc-right-sidebar-host";
  root.className = "rc-right-sidebar";
  root.setAttribute("data-docked", "true");
  root.setAttribute("aria-label", "Right Sidebar");
  root.hidden = true;

  // Prevent pointerdown/wheel/click events from leaking to 3D viewport
  // (do not swallow pointerup so drag/release lifecycles always complete cleanly)
  for (const ev of ["pointerdown", "click", "dblclick", "wheel", "contextmenu"]) {
    root.addEventListener(ev, (e) => e.stopPropagation());
  }

  // Stop viewer keyboard shortcuts while typing inside the sidebar, handle Escape cleanly
  root.addEventListener("keydown", (e) => {
    const t = e.target;
    const isEditor = Boolean(
      t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable),
    );
    if (e.key === "Escape") {
      if (isEditor && typeof t.blur === "function" && t.tagName === "SELECT") {
        e.stopPropagation();
        t.blur();
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      close({ restoreFocus: true });
      return;
    }
    if (isEditor) {
      e.stopPropagation();
    }
  });

  // Resize grip
  const grip = doc.createElement("div");
  grip.className = "rc-rs-grip";
  grip.setAttribute("data-rs-grip", "true");
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "vertical");
  grip.setAttribute("aria-label", "Resize right sidebar");
  grip.tabIndex = 0;
  grip.title = "Drag to pin width · Double-click to resume Auto";

  let resizeStartW = widthPx;
  let resizeDragMoved = false;
  let resizeStartPref = null;
  let resizeStartKey = null;
  const destroyGripDrag = attachPointerDrag(grip, {
    doc,
    onStart() {
      const info = resolveActiveWidthPolicy();
      resizeStartW = widthPx;
      resizeDragMoved = false;
      resizeStartKey = info.prefKey;
      const cur = widthPrefs.get(info.prefKey);
      resizeStartPref = cur ? { ...cur } : null;
    },
    onMove(_e, { dx }) {
      if (!resizeDragMoved && Math.abs(dx) < 2) return;
      resizeDragMoved = true;
      setWidth(resizeStartW - dx);
    },
    onEnd(_e, { cancelled }) {
      if (cancelled) {
        if (resizeStartKey) {
          if (resizeStartPref) widthPrefs.set(resizeStartKey, { ...resizeStartPref });
          else widthPrefs.delete(resizeStartKey);
        }
        updateGeometry();
      }
      if (resizeDragMoved || cancelled) {
        onResize?.({ open: Boolean(activeId), docked, width: widthPx, final: true });
      }
      resizeDragMoved = false;
      resizeStartPref = null;
      resizeStartKey = null;
    },
  });

  grip.addEventListener("dblclick", (e) => {
    e.preventDefault?.();
    e.stopPropagation?.();
    resetToAuto();
  });

  grip.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault?.();
      e.stopPropagation?.();
      const step = e.shiftKey ? 32 : 16;
      const delta = e.key === "ArrowLeft" ? step : -step;
      setWidth(widthPx + delta);
      onResize?.({ open: Boolean(activeId), docked, width: widthPx, final: true });
    } else if (e.key === "Enter" || e.key === "0") {
      e.preventDefault?.();
      e.stopPropagation?.();
      resetToAuto();
    }
  });

  // Header
  const header = doc.createElement("div");
  header.className = "rc-rs-header";
  header.setAttribute("data-rs-header", "true");

  const titleWrap = doc.createElement("div");
  titleWrap.className = "rc-rs-title-wrap";
  const titleEl = doc.createElement("span");
  titleEl.className = "rc-rs-title";
  titleEl.setAttribute("data-rs-title", "true");
  const countEl = doc.createElement("span");
  countEl.className = "rc-rs-count";
  countEl.setAttribute("data-rs-count", "true");
  titleWrap.append(titleEl, countEl);

  const actionsSlot = doc.createElement("div");
  actionsSlot.className = "rc-rs-header-actions";
  actionsSlot.setAttribute("data-rs-actions", "true");

  const btnDock = doc.createElement("button");
  btnDock.type = "button";
  btnDock.className = "rc-rs-icon-btn";
  btnDock.setAttribute("data-rs-dock", "true");
  btnDock.setAttribute("aria-label", "Toggle docked or floating panel");
  btnDock.title = "Toggle docked or floating";
  btnDock.innerHTML = RS_SVG_ICONS.dock;
  btnDock.addEventListener("click", () => toggleDocked());

  const btnClose = doc.createElement("button");
  btnClose.type = "button";
  btnClose.className = "rc-rs-icon-btn";
  btnClose.setAttribute("data-rs-close", "true");
  btnClose.setAttribute("aria-label", "Close panel");
  btnClose.title = "Close (Esc)";
  btnClose.innerHTML = RS_SVG_ICONS.close;
  btnClose.addEventListener("click", () => close({ restoreFocus: true }));

  const headerRight = doc.createElement("div");
  headerRight.className = "rc-rs-header-actions";
  headerRight.append(actionsSlot, btnDock, btnClose);
  header.append(titleWrap, headerRight);

  const body = doc.createElement("div");
  body.className = "rc-rs-body";
  body.setAttribute("data-rs-body", "true");

  root.append(grip, header, body);
  mountRoot.appendChild(root);

  function getPrefKey(paneId = activeId, modeKey = null) {
    const pid = String(paneId || "default");
    const mk = String(modeKey ?? paneModes.get(pid) ?? "default");
    return `${pid}:${mk}`;
  }

  function resolveActiveWidthPolicy() {
    const winW = typeof window !== "undefined" ? window.innerWidth : 1920;
    const winH = typeof window !== "undefined" ? window.innerHeight : 1080;
    const leftEdge = resolveLeftDockRightPx(doc);
    const modeKey = activeId ? (paneModes.get(activeId) || "default") : "default";
    const policy = typeof getWidthPolicy === "function"
      ? getWidthPolicy({
          activeId,
          modeKey,
          docked,
          winW,
          winH,
          leftEdge,
          minWidth,
          maxWidth,
          defaultWidth: baseDefaultWidth,
        })
      : null;
    const effMin = Math.max(120, Number(policy?.minWidth ?? minWidth) || minWidth);
    const effMaxRaw = Number(policy?.maxWidth ?? maxWidth) || maxWidth;
    const effMax = Math.max(effMin, Math.min(effMaxRaw, Math.max(effMin, winW - 24)));
    const prefKey = policy?.widthKey ? String(policy.widthKey) : getPrefKey(activeId, modeKey);
    return { winW, winH, leftEdge, minW: effMin, maxW: effMax, prefKey, modeKey };
  }

  function clampWidth(px, policyInfo = null) {
    const info = policyInfo || resolveActiveWidthPolicy();
    return Math.max(info.minW, Math.min(info.maxW, Math.round(Number(px) || baseDefaultWidth)));
  }

  function updateGeometry() {
    if (updatingGeometry) return;
    updatingGeometry = true;
    try {
      const topPx = resolveRibbonBottomPx(doc);
      const info = resolveActiveWidthPolicy();
      const { winW, winH, leftEdge, prefKey } = info;
      const pref = widthPrefs.get(prefKey);
      const isManual = pref?.mode === "manual" && Number.isFinite(pref.manualPx);
      // Display clamps manual preference to current bounds WITHOUT overwriting manualPx!
      const rawDesired = isManual
        ? pref.manualPx
        : (contentPreferredWidths.has(prefKey) ? contentPreferredWidths.get(prefKey) : baseDefaultWidth);
      const clampedW = clampWidth(rawDesired, info);
      const changed = clampedW !== widthPx;
      widthPx = clampedW;

      const narrowOverlay = docked && winW - leftEdge - clampedW < minCanvasWidth;
      root.setAttribute("data-docked", docked ? "true" : "false");
      root.setAttribute("data-overlay", narrowOverlay ? "true" : "false");
      root.setAttribute("data-width-mode", isManual ? "manual" : "auto");

      if (docked) {
        root.style.top = `${topPx}px`;
        root.style.right = "0px";
        root.style.bottom = "0px";
        root.style.height = "";
        root.style.width = `${clampedW}px`;
      } else {
        const floatTop = Math.min(topPx + 8, Math.max(8, winH - 220));
        const floatH = Math.max(200, Math.min(600, winH - floatTop - 16));
        const floatW = Math.min(clampedW, Math.max(info.minW, winW - 28));
        root.style.top = `${floatTop}px`;
        root.style.right = "12px";
        root.style.bottom = "";
        root.style.height = `${floatH}px`;
        root.style.width = `${floatW}px`;
      }

      if (changed && activeId !== null) {
        onResize?.({ open: true, docked, width: widthPx, final: false });
      }
    } finally {
      updatingGeometry = false;
    }
  }

  function syncHeaderForActive() {
    const meta = activeId ? panes.get(activeId) : null;
    titleEl.textContent = meta?.title || "";
    countEl.textContent = meta?.countText || "";
    actionsSlot.innerHTML = "";
    if (meta?.actionsNodes) {
      for (const n of meta.actionsNodes) {
        if (n) actionsSlot.appendChild(n);
      }
    }
    root.setAttribute("aria-label", meta?.title || "Right Sidebar");
  }

  function registerPane(id, { title = "", countText = "", actionsNodes = [], onShow = null, onHide = null } = {}) {
    const paneEl = doc.createElement("div");
    paneEl.className = "rc-rs-pane";
    paneEl.setAttribute("data-rs-pane", id);
    paneEl.hidden = true;
    body.appendChild(paneEl);

    const meta = {
      id,
      paneEl,
      title: String(title || ""),
      countText: String(countText || ""),
      actionsNodes: Array.isArray(actionsNodes) ? actionsNodes : [],
      onShow,
      onHide,
    };
    panes.set(id, meta);

    return {
      paneEl,
      setTitle(nextTitle, nextCount = "") {
        meta.title = String(nextTitle ?? meta.title);
        meta.countText = String(nextCount ?? "");
        if (activeId === id) syncHeaderForActive();
      },
      setActions(nodes = []) {
        meta.actionsNodes = Array.isArray(nodes) ? nodes : [];
        if (activeId === id) syncHeaderForActive();
      },
      setContentMode(modeKey = "default") {
        setPaneMode(id, modeKey);
      },
      setPreferredWidth(px, { modeKey = null } = {}) {
        setPreferredWidth(id, px, modeKey);
      },
    };
  }

  function activate(id, { opener = null } = {}) {
    if (!id || !panes.has(id)) return false;
    const wasClosed = activeId === null;
    if (wasClosed) {
      openerEl = opener || (doc.activeElement && !root.contains?.(doc.activeElement) ? doc.activeElement : null);
    }

    if (activeId && activeId !== id) {
      const prev = panes.get(activeId);
      if (prev) {
        prev.paneEl.hidden = true;
        prev.onHide?.();
      }
    }

    activeId = id;
    const next = panes.get(id);
    next.paneEl.hidden = false;
    root.hidden = false;
    syncHeaderForActive();
    updateGeometry();
    next.onShow?.();
    onResize?.({ open: true, docked, width: widthPx, final: true });
    return true;
  }

  function close({ restoreFocus = true } = {}) {
    if (closingGuard || activeId === null) return false;
    closingGuard = true;
    try {
      const prevId = activeId;
      const prev = panes.get(prevId);
      activeId = null;
      if (prev) {
        prev.paneEl.hidden = true;
        prev.onHide?.();
      }
      root.hidden = true;
      onClose?.(prevId);
      onResize?.({ open: false, docked, width: widthPx, final: true });
      if (restoreFocus && openerEl && typeof openerEl.focus === "function") {
        try {
          openerEl.focus();
        } catch {
          /* opener detached */
        }
      }
      openerEl = null;
      return true;
    } finally {
      closingGuard = false;
    }
  }

  function setDocked(nextDocked) {
    const next = Boolean(nextDocked);
    if (docked === next) return;
    docked = next;
    updateGeometry();
    onDockChange?.(docked);
    onResize?.({ open: Boolean(activeId), docked, width: widthPx, final: true });
  }

  function toggleDocked() {
    setDocked(!docked);
  }

  function setPaneMode(paneId, modeKey = "default") {
    if (!paneId) return;
    const nextMode = String(modeKey || "default");
    if (paneModes.get(paneId) === nextMode) return;
    paneModes.set(paneId, nextMode);
    if (activeId === paneId) {
      updateGeometry();
    }
  }

  function setPreferredWidth(paneId, px, modeKey = null) {
    if (!paneId || !Number.isFinite(Number(px))) return;
    const key = getPrefKey(paneId, modeKey);
    const rounded = Math.ceil(Number(px));
    if (contentPreferredWidths.get(key) === rounded) return;
    contentPreferredWidths.set(key, rounded);
    if (activeId === paneId) {
      const info = resolveActiveWidthPolicy();
      if (info.prefKey === key) {
        updateGeometry();
      }
    }
  }

  function getWidthMode(paneId = activeId, modeKey = null) {
    const key = getPrefKey(paneId, modeKey);
    return widthPrefs.get(key)?.mode === "manual" ? "manual" : "auto";
  }

  function resetToAuto(paneId = activeId, modeKey = null) {
    const info = resolveActiveWidthPolicy();
    const key = paneId ? getPrefKey(paneId, modeKey) : info.prefKey;
    widthPrefs.set(key, { mode: "auto", manualPx: null });
    updateGeometry();
    onResize?.({ open: Boolean(activeId), docked, width: widthPx, final: true });
  }

  function setWidth(px) {
    const info = resolveActiveWidthPolicy();
    const clamped = clampWidth(px, info);
    widthPrefs.set(info.prefKey, { mode: "manual", manualPx: clamped });
    if (clamped === widthPx) return;
    widthPx = clamped;
    updateGeometry();
    onResize?.({ open: Boolean(activeId), docked, width: widthPx, final: false });
  }

  function setTheme(themeMode) {
    if (themeMode === "dark" || themeMode === "light") {
      root.setAttribute("data-rs-theme", themeMode);
    } else {
      root.removeAttribute("data-rs-theme");
    }
  }

  const onWindowResize = () => updateGeometry();
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onWindowResize);
    doc.addEventListener?.("fullscreenchange", onWindowResize);
  }

  let ribbonObserver = null;
  let leftDockObserver = null;
  if (typeof ResizeObserver !== "undefined") {
    const ribbon = doc.getElementById?.("ribbon");
    if (ribbon) {
      ribbonObserver = new ResizeObserver(updateGeometry);
      ribbonObserver.observe(ribbon);
    }
    const leftDock = doc.getElementById?.("sidebar") || doc.getElementById?.("dock-properties-pane");
    if (leftDock) {
      leftDockObserver = new ResizeObserver(updateGeometry);
      leftDockObserver.observe(leftDock);
    }
  }

  updateGeometry();

  return {
    el: root,
    registerPane,
    activate,
    close,
    getActiveId: () => activeId,
    isOpen: () => activeId !== null && !root.hidden,
    isDocked: () => docked,
    setDocked,
    toggleDocked,
    getWidth: () => widthPx,
    setWidth,
    getWidthMode,
    resetToAuto,
    setPaneMode,
    setPreferredWidth,
    setTheme,
    updateGeometry,
    destroy() {
      ribbonObserver?.disconnect();
      leftDockObserver?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", onWindowResize);
        doc.removeEventListener?.("fullscreenchange", onWindowResize);
      }
      destroyGripDrag();
      panes.clear();
      root.remove?.();
    },
  };
}
