// Saved Viewpoints UI Panel for viewer-core (Navisworks & Revizto style).
//
// Provides a compact floating drawer for capturing, organizing, stepping through,
// renaming, updating, and importing/exporting Saved Viewpoints.

import { computePerfHudTopOffset } from "./perf-hud.js";
import { createTextMeasurer } from "./column-sizing.js";

export function mountViewpointsPanel(
  container,
  controller,
  {
    chunkedManager = null,
    onOpenChange = null,
    showSavePill = false,
    mountTarget = null,
    hosted = false,
    onCountChange = null,
    onPreferredWidthChange = null,
  } = {},
) {
  if (!container || !controller || typeof document === "undefined") {
    return {
      open() {},
      close() {},
      toggle() {},
      isOpen: () => false,
      getHeaderControls: () => [],
      dispose() {},
    };
  }

  const root = document.createElement("aside");
  root.className = "vc-viewpoints-panel";
  if (hosted) root.setAttribute("data-hosted", "true");
  root.hidden = true;
  root.setAttribute("aria-label", "Saved Viewpoints");
  if (!hosted) {
    root.style.cssText = [
      "position:absolute",
      "top:172px",
      "right:14px",
      "width:296px",
      "max-height:calc(100% - 210px)",
      "display:flex",
      "flex-direction:column",
      "background:rgba(16,19,25,0.94)",
      "backdrop-filter:blur(10px)",
      "border:1px solid rgba(148,163,184,0.22)",
      "border-radius:10px",
      "box-shadow:0 12px 32px rgba(0,0,0,0.45)",
      "color:#e2e8f0",
      "font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
      "font-size:12px",
      "z-index:106",
      "overflow:hidden",
    ].join(";");
  } else {
    root.style.cssText = "display:flex;flex-direction:column;width:100%;height:100%;min-height:0;overflow:hidden;";
  }

  root.innerHTML = `
    <div data-vp-header style="display:flex;align-items:center;justify-content:space-between;padding:9px 11px;border-bottom:1px solid rgba(148,163,184,0.16);background:rgba(30,41,59,0.5);">
      <span style="font-weight:600;letter-spacing:0.02em;color:#f8fafc;">Saved Viewpoints <span data-vp-count style="color:#94a3b8;font-weight:500;">(0)</span></span>
      <div style="display:flex;gap:4px;align-items:center;">
        <button type="button" data-vp-prev title="Previous Viewpoint" style="background:rgba(51,65,85,0.7);border:1px solid rgba(148,163,184,0.25);color:#e2e8f0;border-radius:5px;padding:2px 7px;cursor:pointer;">◀</button>
        <button type="button" data-vp-next title="Next Viewpoint" style="background:rgba(51,65,85,0.7);border:1px solid rgba(148,163,184,0.25);color:#e2e8f0;border-radius:5px;padding:2px 7px;cursor:pointer;">▶</button>
        <button type="button" data-vp-close title="Close (Esc)" style="background:transparent;border:none;color:#94a3b8;font-size:15px;line-height:1;padding:2px 5px;cursor:pointer;">✕</button>
      </div>
    </div>
    <div data-vp-input-row style="display:flex;gap:4px;padding:6px 8px;border-bottom:1px solid ${hosted ? "var(--rs-border,#c7ccd2)" : "rgba(148,163,184,0.12)"};background:${hosted ? "var(--rs-chrome,#f2f3f5)" : "transparent"};flex-shrink:0;">
      <input type="text" data-vp-name placeholder="Viewpoint name (optional)..." aria-label="Viewpoint name" style="flex:1;min-width:0;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.28);border-radius:6px;padding:5px 8px;color:#f8fafc;font-size:12px;outline:none;" />
      <button type="button" data-vp-save style="background:#2563eb;border:none;color:#ffffff;border-radius:6px;padding:5px 10px;font-weight:600;cursor:pointer;white-space:nowrap;">+ Save</button>
    </div>
    <div data-vp-list style="flex:1;min-height:0;overflow-y:auto;padding:${hosted ? "3px 0" : "6px 8px"};display:flex;flex-direction:column;gap:${hosted ? "0" : "5px"};"></div>
    <div data-vp-footer style="display:flex;justify-content:space-between;align-items:center;padding:${hosted ? "5px 8px" : "7px 10px"};border-top:1px solid ${hosted ? "var(--rs-border,#c7ccd2)" : "rgba(148,163,184,0.14)"};background:${hosted ? "var(--rs-chrome,#f2f3f5)" : "rgba(15,23,42,0.55)"};gap:6px;flex-shrink:0;">
      <button type="button" data-vp-import style="flex:1;background:rgba(51,65,85,0.65);border:1px solid rgba(148,163,184,0.24);color:#cbd5e1;border-radius:5px;padding:4px 8px;font-size:11px;cursor:pointer;">Import JSON</button>
      <button type="button" data-vp-export style="flex:1;background:rgba(51,65,85,0.65);border:1px solid rgba(148,163,184,0.24);color:#cbd5e1;border-radius:5px;padding:4px 8px;font-size:11px;cursor:pointer;">Export JSON</button>
      <input type="file" data-vp-file accept=".json,application/json" hidden />
    </div>
  `;

  const stopProp = (e) => e.stopPropagation();

  // Optional floating pill in top-right of viewport:
  // By default, Save View and Saved Viewpoints live in the main Ribbon (Model -> VIEWS),
  // so this floating pill stays hidden unless chunked-bundle Load Area controls are active
  // (or showSavePill is explicitly enabled).
  const quickPill = document.createElement("div");
  quickPill.className = "vc-viewpoints-pill";
  quickPill.style.cssText = [
    "position:absolute",
    "top:128px",
    "right:14px",
    `display:${showSavePill ? "flex" : "none"}`,
    "align-items:center",
    "gap:2px",
    "background:rgba(16,19,25,0.92)",
    "backdrop-filter:blur(10px)",
    "border:1px solid rgba(148,163,184,0.28)",
    "border-radius:8px",
    "padding:3px",
    "box-shadow:0 6px 20px rgba(0,0,0,0.35)",
    "font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
    "font-size:12px",
    "z-index:107",
  ].join(";");

  const areaBorderStyle = showSavePill
    ? "padding-right:4px;margin-right:2px;border-right:1px solid rgba(148,163,184,0.22);"
    : "";
  const saveControlsDisplay = showSavePill ? "flex" : "none";

  quickPill.innerHTML = `
    <div data-vp-area-wrap style="display:none;align-items:center;gap:3px;${areaBorderStyle}">
      <button type="button" data-vp-load-area title="Load & pin all chunks within radius around your current view" style="display:flex;align-items:center;gap:4px;background:#0f766e;border:none;color:#ffffff;border-radius:6px;padding:5px 9px;font-weight:600;cursor:pointer;white-space:nowrap;">
        <span data-vp-load-area-label>Load Area</span>
      </button>
      <select data-vp-radius title="Load radius around camera target" style="background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.28);color:#e2e8f0;border-radius:5px;padding:4px 4px;font-size:11px;cursor:pointer;outline:none;">
        <option value="30">30 m</option>
        <option value="60" selected>60 m</option>
        <option value="120">120 m</option>
        <option value="250">250 m</option>
      </select>
      <button type="button" data-vp-clear-area title="Unload pinned area chunks (keep Principal)" style="display:none;background:rgba(51,65,85,0.75);border:1px solid rgba(148,163,184,0.25);color:#cbd5e1;border-radius:5px;padding:4px 7px;font-size:11px;cursor:pointer;white-space:nowrap;">Clear</button>
    </div>
    <button type="button" data-vp-quick-save title="Save Viewpoint (1-click)" style="display:${saveControlsDisplay};align-items:center;gap:5px;background:#2563eb;border:none;color:#ffffff;border-radius:6px;padding:5px 9px;font-weight:600;cursor:pointer;white-space:nowrap;">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/><line x1="12" y1="10" x2="12" y2="16"/><line x1="9" y1="13" x2="15" y2="13"/></svg>
      <span data-vp-quick-label>Save View</span>
    </button>
    <button type="button" data-vp-toggle title="Saved Viewpoints (Ctrl+Shift+V)" style="display:${saveControlsDisplay};align-items:center;gap:4px;background:transparent;border:none;color:#e2e8f0;border-radius:6px;padding:5px 8px;font-weight:500;cursor:pointer;white-space:nowrap;">
      <span data-vp-pill-count>0</span>
      <span style="font-size:10px;opacity:0.75;">▾</span>
    </button>
  `;

  for (const evt of ["pointerdown", "pointerup", "mousedown", "click", "dblclick", "wheel"]) {
    quickPill.addEventListener(evt, stopProp);
  }
  container.appendChild(quickPill);

  let chunkedActive = false;
  function isQuickPillVisible() {
    return Boolean(showSavePill || chunkedActive);
  }

  function syncTopOffset() {
    try {
      const ribbon = document.getElementById("ribbon");
      const cRect = container.getBoundingClientRect?.();
      const rRect = ribbon?.getBoundingClientRect?.();
      const topPx = computePerfHudTopOffset({
        containerTop: cRect?.top || 0,
        ribbonBottom: rRect && rRect.height > 0 ? rRect.bottom : null,
        ribbonHeight: rRect && rRect.height > 0 ? rRect.height : null,
        gapPx: 10,
      });
      quickPill.style.top = `${topPx}px`;
      if (!hosted) {
        root.style.top = `${isQuickPillVisible() ? topPx + 42 : topPx}px`;
      }
    } catch { /* headless */ }
  }
  syncTopOffset();
  let ro = null;
  if (typeof ResizeObserver !== "undefined") {
    const ribbon = document.getElementById("ribbon");
    if (ribbon) {
      ro = new ResizeObserver(syncTopOffset);
      ro.observe(ribbon);
    }
  }
  window.addEventListener("resize", syncTopOffset);

  const areaWrap = quickPill.querySelector("[data-vp-area-wrap]");
  const loadAreaBtn = quickPill.querySelector("[data-vp-load-area]");
  const loadAreaLabel = quickPill.querySelector("[data-vp-load-area-label]");
  const radiusSelect = quickPill.querySelector("[data-vp-radius]");
  const clearAreaBtn = quickPill.querySelector("[data-vp-clear-area]");
  const quickSaveBtn = quickPill.querySelector("[data-vp-quick-save]");
  const quickSaveLabel = quickPill.querySelector("[data-vp-quick-label]");
  const toggleBtn = quickPill.querySelector("[data-vp-toggle]");
  const pillCountEl = quickPill.querySelector("[data-vp-pill-count]");

  let areaBusy = false;
  function syncChunkedState(st) {
    chunkedActive = Boolean(st && st.active);
    quickPill.style.display = isQuickPillVisible() ? "flex" : "none";
    syncTopOffset();
    if (!chunkedActive) {
      areaWrap.style.display = "none";
      return;
    }
    areaWrap.style.display = "flex";
    const pinnedDetailCount = (st.chunks || []).filter((c) => c.loaded && c.pinned && !c.isPrincipal).length;
    clearAreaBtn.style.display = pinnedDetailCount > 0 ? "inline-block" : "none";
    if (pinnedDetailCount > 0) {
      clearAreaBtn.textContent = `Clear (${pinnedDetailCount})`;
    }
  }

  let unsubChunked = null;
  if (chunkedManager && typeof chunkedManager.subscribe === "function") {
    unsubChunked = chunkedManager.subscribe(syncChunkedState);
    syncChunkedState(chunkedManager.getState?.());
  }

  loadAreaBtn.addEventListener("click", async () => {
    if (areaBusy || !chunkedManager?.loadChunksInRadius) return;
    areaBusy = true;
    loadAreaBtn.disabled = true;
    const radiusM = Number(radiusSelect.value) || 60;
    try {
      const res = await chunkedManager.loadChunksInRadius(radiusM, {
        onProgress: (done, total) => {
          loadAreaLabel.textContent = `Loading ${done}/${total}...`;
        },
      });
      loadAreaLabel.textContent = res.matched > 0 ? `Loaded (${res.matched})` : "No chunks";
      setTimeout(() => {
        if (!areaBusy) loadAreaLabel.textContent = "Load Area";
      }, 1400);
    } catch (err) {
      console.error("[Load Area] error:", err);
      loadAreaLabel.textContent = "Load Area";
    } finally {
      areaBusy = false;
      loadAreaBtn.disabled = false;
    }
  });

  clearAreaBtn.addEventListener("click", async () => {
    if (areaBusy || !chunkedManager?.clearPinnedDetailChunks) return;
    areaBusy = true;
    clearAreaBtn.disabled = true;
    try {
      await chunkedManager.clearPinnedDetailChunks();
    } finally {
      areaBusy = false;
      clearAreaBtn.disabled = false;
    }
  });

  let flashTimer = null;
  quickSaveBtn.addEventListener("click", () => {
    const vp = controller.captureCurrentViewpoint();
    if (!vp) return;
    quickSaveBtn.style.background = "#16a34a";
    quickSaveLabel.textContent = "Saved!";
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      quickSaveBtn.style.background = "#2563eb";
      quickSaveLabel.textContent = "Save View";
    }, 1100);
  });
  toggleBtn.addEventListener("click", () => setOpen(root.hidden));

  // Prevent viewport raycasting / camera drag from firing when interacting with the panel
  for (const evt of ["pointerdown", "pointerup", "mousedown", "click", "dblclick", "wheel"]) {
    root.addEventListener(evt, stopProp);
  }

  (mountTarget || container).appendChild(root);

  const countEl = root.querySelector("[data-vp-count]");
  const nameInput = root.querySelector("[data-vp-name]");
  const saveBtn = root.querySelector("[data-vp-save]");
  const prevBtn = root.querySelector("[data-vp-prev]");
  const nextBtn = root.querySelector("[data-vp-next]");
  const closeBtn = root.querySelector("[data-vp-close]");
  const listEl = root.querySelector("[data-vp-list]");
  const exportBtn = root.querySelector("[data-vp-export]");
  const importBtn = root.querySelector("[data-vp-import]");
  const fileInput = root.querySelector("[data-vp-file]");

  function doSave() {
    const vp = controller.captureCurrentViewpoint({ name: nameInput.value });
    if (vp) {
      nameInput.value = "";
    }
  }

  saveBtn.addEventListener("click", doSave);
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      doSave();
    }
  });
  prevBtn.addEventListener("click", () => void controller.prevViewpoint({ animate: true }));
  nextBtn.addEventListener("click", () => void controller.nextViewpoint({ animate: true }));
  closeBtn.addEventListener("click", () => setOpen(false));

  exportBtn.addEventListener("click", () => {
    const json = controller.exportJson();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "viewpoints.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  importBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      controller.importJson(text, { merge: true });
    } catch (err) {
      console.error("[Viewpoints] import error:", err);
    }
  });

  // Hosted header prev/next buttons (for shared right-sidebar title strip)
  const hostPrevBtn = document.createElement("button");
  hostPrevBtn.type = "button";
  hostPrevBtn.className = "rc-rs-icon-btn";
  hostPrevBtn.textContent = "◀";
  hostPrevBtn.title = "Previous Viewpoint";
  hostPrevBtn.setAttribute("aria-label", "Previous Viewpoint");
  hostPrevBtn.addEventListener("click", () => void controller.prevViewpoint({ animate: true }));

  const hostNextBtn = document.createElement("button");
  hostNextBtn.type = "button";
  hostNextBtn.className = "rc-rs-icon-btn";
  hostNextBtn.textContent = "▶";
  hostNextBtn.title = "Next Viewpoint";
  hostNextBtn.setAttribute("aria-label", "Next Viewpoint");
  hostNextBtn.addEventListener("click", () => void controller.nextViewpoint({ animate: true }));

  const vpMeasurer = createTextMeasurer({ maxEntries: 512 });

  function render(state) {
    countEl.textContent = `(${state.count})`;
    pillCountEl.textContent = String(state.count);
    prevBtn.disabled = state.count === 0;
    nextBtn.disabled = state.count === 0;
    hostPrevBtn.disabled = state.count === 0;
    hostNextBtn.disabled = state.count === 0;
    onCountChange?.(state.count);
    listEl.innerHTML = "";

    if (state.viewpoints.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText = `color:${hosted ? "var(--rs-muted,#5a636e)" : "#64748b"};text-align:center;padding:18px 8px;line-height:1.4;`;
      empty.textContent = "No saved viewpoints yet. Navigate to any angle and click + Save.";
      listEl.appendChild(empty);
      if (hosted) onPreferredWidthChange?.(280);
      return;
    }

    let maxRowWidth = 280;
    const vpFont = '500 12px "Segoe UI", system-ui, -apple-system, sans-serif';
    for (const vp of state.viewpoints) {
      const nameW = vpMeasurer.measure(vp.name || "", vpFont);
      // Camera icon (22) + name + 3 action buttons (66) + gaps/padding/scrollbar (48)
      const needed = 22 + nameW + 66 + 48;
      if (needed > maxRowWidth) maxRowWidth = needed;
      const isActive = vp.id === state.activeId;
      const row = document.createElement("div");
      row.setAttribute("data-vp-row", vp.id);
      row.setAttribute("data-active", isActive ? "true" : "false");
      row.setAttribute("tabindex", "0");
      row.style.cssText = [
        "display:flex",
        "align-items:center",
        "justify-content:space-between",
        "gap:6px",
        "padding:6px 8px",
        "border-radius:6px",
        "cursor:pointer",
        `background:${isActive ? "rgba(37,99,235,0.24)" : "rgba(30,41,59,0.55)"}`,
        `border:1px solid ${isActive ? "rgba(96,165,250,0.55)" : "rgba(148,163,184,0.14)"}`,
      ].join(";");

      if (hosted) {
        const camIcon = document.createElement("span");
        camIcon.style.cssText = "width:16px;height:16px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;opacity:0.8;";
        camIcon.innerHTML =
          '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="square" aria-hidden="true">' +
          '<path d="M1.5 4.5h3l1-1.5h5l1 1.5h3v8h-13z"/><circle cx="8" cy="8.5" r="2.3"/></svg>';
        row.appendChild(camIcon);
      }

      const labelWrap = document.createElement("div");
      labelWrap.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;";

      const title = document.createElement("span");
      title.style.cssText = `font-weight:500;color:${hosted ? "inherit" : "#f1f5f9"};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
      title.textContent = vp.name;
      title.title = vp.name;
      labelWrap.appendChild(title);

      if (vp.section) {
        const badge = document.createElement("span");
        badge.style.cssText = `font-size:10px;color:${hosted ? "var(--rs-accent,#0070c0)" : "#38bdf8"};`;
        badge.textContent = "Section Box";
        labelWrap.appendChild(badge);
      }

      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;gap:2px;flex-shrink:0;";

      const mkBtn = (txt, titleText, onClick) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = txt;
        b.title = titleText;
        b.setAttribute("aria-label", `${titleText}: ${vp.name}`);
        b.style.cssText = `background:transparent;border:none;color:${hosted ? "var(--rs-muted,#5a636e)" : "#94a3b8"};font-size:12px;padding:2px 5px;border-radius:0;cursor:pointer;`;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          onClick();
        });
        return b;
      };

      actions.appendChild(mkBtn("↻", "Update to current camera", () => controller.updateViewpointCamera(vp.id)));
      actions.appendChild(mkBtn("✎", "Rename viewpoint", () => {
        const next = window.prompt("Rename viewpoint:", vp.name);
        if (next !== null && next.trim()) controller.renameViewpoint(vp.id, next);
      }));
      actions.appendChild(mkBtn("✕", "Delete viewpoint", () => controller.deleteViewpoint(vp.id)));

      row.appendChild(labelWrap);
      row.appendChild(actions);
      row.addEventListener("click", () => void controller.applyViewpoint(vp.id, { animate: true }));
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void controller.applyViewpoint(vp.id, { animate: true });
        }
      });
      listEl.appendChild(row);
    }

    if (hosted) {
      onPreferredWidthChange?.(Math.ceil(maxRowWidth));
    }
  }

  const unsub = controller.subscribe(render);

  function setOpen(open, { silent = false } = {}) {
    const next = Boolean(open);
    root.hidden = !next;
    root.style.display = next ? "flex" : "none";
    if (!silent) onOpenChange?.(next);
  }
  setOpen(false, { silent: true });

  return {
    open: (opts) => setOpen(true, opts),
    close: (opts) => setOpen(false, opts),
    toggle: () => setOpen(root.hidden),
    isOpen: () => !root.hidden,
    getHeaderControls: () => [hostPrevBtn, hostNextBtn],
    dispose() {
      clearTimeout(flashTimer);
      ro?.disconnect();
      window.removeEventListener("resize", syncTopOffset);
      unsub();
      unsubChunked?.();
      quickPill.remove();
      root.remove();
    },
  };
}
